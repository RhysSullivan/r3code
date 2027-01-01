import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  TopicProjectConflictError,
  type TopicProjectListItem,
} from "@t3tools/contracts/topicProject";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import {
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "./rpc/index.ts";
import { topicProjectError, withTopicProjectList } from "./topicProjectResponses.ts";

const STUDIO = EnvironmentId.make("env-studio");
const item = (slug: string) => ({ slug, name: slug }) as TopicProjectListItem;

describe("answers from a machine", () => {
  const failure = (error: unknown) => AsyncResult.failure<never, unknown>(Cause.fail(error));
  const status = (code: number) =>
    failure(
      new RemoteEnvironmentAuthUndeclaredStatusError({
        status: code,
        requestUrl: "https://studio.test/api/topic-projects",
      }),
    );
  const cached = new Map([[STUDIO, [item("evergreen")]]]);

  it("drops a machine without projects but keeps the last list while one is unreachable", () => {
    expect(withTopicProjectList(cached, STUDIO, status(404)).size).toBe(0);
    expect(withTopicProjectList(new Map(), STUDIO, status(404)).size).toBe(0);
    expect(withTopicProjectList(cached, STUDIO, status(502))).toBe(cached);
    // Unchanged answers keep their identity, so thread rows do not render again.
    expect(
      withTopicProjectList(cached, STUDIO, AsyncResult.success({ projects: [item("evergreen")] })),
    ).toBe(cached);
  });

  it("finds a save conflict inside the HTTP client's error", () => {
    const conflict = new TopicProjectConflictError({ path: "PROJECT.md", currentSha256: "newer" });
    const wrapped = new RemoteEnvironmentAuthFetchError({ message: "failed", cause: conflict });
    expect(topicProjectError(failure(wrapped))).toBe(conflict);
    expect(topicProjectError(failure(new Error("offline")))).toBeNull();
  });
});
