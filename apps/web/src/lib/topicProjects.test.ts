import { describe, expect, it } from "@effect/vitest";
import { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as HttpClient from "effect/http/HttpClient";

import {
  isTopicProjectConflict,
  requestTopicProjects,
  requestWriteTopicProjectInstructions,
  topicProjectErrorMessage,
} from "./topicProjects";

const target = {
  _tag: "PrimaryConnectionTarget" as const,
  environmentId: EnvironmentId.make("env"),
  label: "Test",
  httpBaseUrl: "http://t3.test",
  wsBaseUrl: "ws://t3.test",
};

/** Runs one request against a server that always gives `response`. */
const against = Effect.fnUntraced(function* <A, E>(
  response: () => Response,
  request: Effect.Effect<A, E, EnvironmentSupervisor.EnvironmentSupervisor | HttpClient.HttpClient>,
) {
  const sent: Request[] = [];
  const prepared = yield* SubscriptionRef.make(
    Option.some({
      environmentId: target.environmentId,
      label: target.label,
      httpBaseUrl: target.httpBaseUrl,
      socketUrl: target.wsBaseUrl,
      httpAuthorization: { _tag: "Bearer" as const, token: "secret" },
      target,
    }),
  );
  const result = yield* request.pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, {
      target,
      prepared,
    } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
    Effect.provide(
      layerRemoteHttpClient(async (input, init) => {
        sent.push(new Request(input, init));
        return response();
      }),
    ),
    Effect.result,
  );
  return { result, sent };
});

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("topic project requests", () => {
  it.effect.each([
    {
      server: "has no such route",
      response: () => new Response("Not Found", { status: 404 }),
    },
    {
      server: "answers it with the web app's page",
      response: () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
    },
  ])("reads a server that $server as having no projects", ({ response }) =>
    Effect.gen(function* () {
      const { result } = yield* against(response, requestTopicProjects);
      expect(result).toMatchObject({
        _tag: "Success",
        success: { supported: false, projects: [] },
      });
    }),
  );

  it.effect("still fails when a server with projects is broken", () =>
    Effect.gen(function* () {
      const { result } = yield* against(
        () => new Response("Bad gateway", { status: 502 }),
        requestTopicProjects,
      );
      expect(result._tag).toBe("Failure");
    }),
  );

  it.effect("names the version an edit replaces and reports a newer one as a conflict", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* against(
        () =>
          json(
            { _tag: "TopicProjectConflictError", path: "PROJECT.md", currentSha256: "newer" },
            409,
          ),
        requestWriteTopicProjectInstructions({
          slug: "evergreen",
          content: "Be brief.",
          expectedSha256: "older",
        }),
      );
      const request = sent[0]!;
      expect(request.url).toBe("http://t3.test/api/topic-projects/evergreen/instructions");
      expect(request.headers.get("authorization")).toBe("Bearer secret");
      expect(yield* Effect.promise(() => request.json())).toEqual({
        content: "Be brief.",
        expectedSha256: "older",
      });
      if (result._tag !== "Failure") throw new Error("Expected a conflict");
      expect(isTopicProjectConflict(result.failure)).toBe(true);
      expect(topicProjectErrorMessage(result.failure, mSource)).toBe(
        "This file changed since you opened it.",
      );
    }),
  );
});
