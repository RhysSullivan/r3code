import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import {
  makeRun,
  makeThread,
  makeTurnItem,
  runEvent,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../../../testkit/PersistenceFixtures.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as TextGenerators from "../../../textGeneration/TextGenerators.ts";
import { applyCaptainChange } from "../../../topicProjects/responsibilities.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const captain = ThreadId.make("captain");
/** What the model that compares a closing with the user's words answers, and what it was asked. */
const model = { asked: new Array<string>(), reply: "" };

const layer = McpHttpServer.layerResponsibilityToolkit.pipe(
  Layer.provideMerge(TopicProjectStore.layer),
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ prefix: "t3-responsibilities-" })),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "responsibility-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "responsibility-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const close = (id: string) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) =>
      server.callTool({
        name: "t3_responsibilities_update",
        arguments: { update: [{ id, status: "done", note: "The button is blue." }] },
      }),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("env-local"),
      requestNamespace: "captain",
      thread: {
        threadId: captain,
        providerSessionId: "session",
        providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
      },
      client: undefined,
      capabilities: new Set(["orchestration", "captain"] as const),
      issuedAt: 0,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
    Effect.provideService(TextGenerators.TextGenerators, {
      runner: () =>
        Effect.succeed((request) => {
          model.asked.push(request.prompt);
          return TextGenerationOperations.decodeJsonReply(request, "test", model.reply);
        }),
      listModels: () => Effect.die("Unexpected model search"),
    }),
    Effect.map((result) => {
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
      return result.structuredContent as { readonly note?: string };
    }),
  );

it.effect("closes at once what the user has, and shows their words where a part is missing", () =>
  Effect.gen(function* () {
    const store = yield* TopicProjectStore.TopicProjectStore;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const at = DateTime.formatIso(now);
    const run = makeRun(captain, RunId.make("run"), now, { status: "running" });
    const said = (id: string, ordinal: number, sentMessage: string) =>
      turnItemUpdatedEvent(
        id,
        makeTurnItem(captain, TurnItemId.make(id), now, {
          type: "dynamic_tool",
          toolName: "mcp__t3-code__message_user",
          input: {},
          output: { sentMessage },
          runId: run.id,
          ordinal,
        }),
      );
    yield* eventSink.write({
      events: [
        threadCreatedEvent("captain", makeThread(captain, now, { captain: { promotedAt: at } })),
        runEvent("run", "run.created", run),
        said("result", 1, "Your button is blue on every page now."),
        said("answer", 2, "No, a blue button costs nothing extra."),
      ],
    });
    const { slug } = yield* store.create({ name: "Shop" });
    yield* store.update(slug, { coordinatorThreadId: captain });
    const ask = (text: string) => ({
      title: text,
      status: "in_progress" as const,
      handlers: [],
      sources: [
        { messageId: MessageId.make(`message ${text}`), threadId: captain, text, sentAt: at },
      ],
    });
    yield* store.changeResponsibilities(slug, (state) =>
      Effect.succeed([
        Result.getOrThrow(
          applyCaptainChange(
            state,
            {
              add: [
                ask("Make the button blue."),
                ask("Make it blink."),
                ask("Make it round."),
                ask("Make it big."),
              ],
            },
            at,
          ),
        ).state,
        undefined,
      ] as const),
    );
    yield* store.changeWorkDone(slug, () =>
      Effect.succeed([
        {
          version: 1 as const,
          nextId: 2,
          entries: [
            {
              id: "w1",
              threadId: captain,
              messages: [
                { itemId: TurnItemId.make("result"), runId: run.id, type: "news" as const, at },
              ],
              opening: "Your button is blue",
              responsibilities: ["r1"],
              createdAt: at,
              updatedAt: at,
            },
          ],
        },
        undefined,
      ] as const),
    );
    const statusOf = (id: string) =>
      Effect.map(
        store.responsibilities(slug),
        ({ entries }) => entries.find((entry) => entry.id === id)?.status,
      );

    model.reply = '{"items": [{"item": 1, "missing": "none", "verdict": "met"}]}';
    expect((yield* close("r1")).note ?? "").not.toContain("still open");
    expect(yield* statusOf("r1")).toBe("done");
    const [prompt = ""] = model.asked;
    const [about = "", lately = ""] = prompt.split("The last messages the user got");
    expect(about).toContain("Make the button blue.");
    expect(about).toContain("Your button is blue on every page now.");
    expect(lately).toContain("No, a blue button costs nothing extra.");
    expect(lately).not.toContain("Your button is blue on every page now.");

    // A part is missing, or no model could tell: the captain reads the words and decides.
    for (const [id, words, reply] of [
      ["r2", "Make it blink.", '{"items": [{"item": 1, "missing": "blink", "verdict": "open"}]}'],
      ["r3", "Make it round.", "I cannot say."],
    ] as const) {
      model.reply = reply;
      expect((yield* close(id)).note).toContain(`${id} is still open`);
      expect((yield* close("r1")).note ?? "").not.toContain("still open");
      expect(yield* statusOf(id)).toBe("in_progress");
      const asked = model.asked.length;
      expect((yield* close(id)).note ?? "").not.toContain(words);
      expect(yield* statusOf(id)).toBe("done");
      expect(model.asked).toHaveLength(asked);
    }

    // They wrote again while it was compared, which may ask for more.
    yield* eventSink.write({
      events: [
        turnItemUpdatedEvent(
          "more",
          makeTurnItem(captain, TurnItemId.make("more"), now, {
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("more"),
            inputIntent: "steer",
            text: "And make it bigger still.",
            attachments: [],
            status: "pending",
            runId: run.id,
            ordinal: 3,
          }),
        ),
      ],
    });
    model.reply = '{"items": [{"item": 1, "missing": "none", "verdict": "met"}]}';
    expect((yield* close("r4")).note).toContain("r4 is still open");
  }).pipe(Effect.provide(layer)),
);
