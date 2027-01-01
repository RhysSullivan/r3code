import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { NOTIFICATION_TITLE_RULE } from "@t3tools/shared/notificationTitle";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ChatNotificationStore from "../../../topicProjects/ChatNotificationStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { fileChatMention } from "./chatMention.ts";
import type { ChatMentionInput } from "./tools.ts";

const now = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");
const decodeThread = Schema.decodeSync(OrchestrationV2AppThread);
const base = decodeThread({
  id: "main",
  projectId: "workspace",
  title: "main",
  providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: "main", parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});
const id = (name: string) => ThreadId.make(name);
const threads: ReadonlyArray<OrchestrationV2AppThread> = [
  base,
  {
    ...base,
    id: id("worker"),
    lineage: {
      rootThreadId: base.id,
      parentThreadId: base.id,
      relationshipToParent: "subagent",
    },
  },
  // Its parent runs on another machine.
  {
    ...base,
    id: id("linked"),
    delegatedFrom: {
      environmentId: EnvironmentId.make("another-machine"),
      threadId: id("over-there"),
      title: "Over there",
    },
  },
];

const setUp = Effect.gen(function* () {
  const services = yield* Layer.build(
    ChatNotificationStore.layer.pipe(
      Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ prefix: "t3-chat-mention-" })),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    ),
  );
  const eventSink = Context.get(services, EventSink.EventSinkV2);
  yield* eventSink.write({
    events: threads.map((thread) => ({
      id: EventId.make(`create-${thread.id}`),
      type: "thread.created",
      threadId: thread.id,
      occurredAt: now,
      payload: thread,
    })),
  });
  return {
    send: (
      thread: string,
      text: string,
      { title = "A form to sign", ...mention }: Partial<ChatMentionInput>,
    ) =>
      fileChatMention(text, { title, ...mention }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("here"),
          requestNamespace: `thread:${thread}`,
          thread: {
            threadId: id(thread),
            providerSessionId: ProviderSessionId.make(`session:${thread}`),
            providerInstanceId: ProviderInstanceId.make("codex"),
            subagent: false,
          },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
          agentGroups: false,
        }),
        Effect.provideContext(services),
      ),
    entries: Effect.map(
      Context.get(services, ChatNotificationStore.ChatNotificationStore).sent,
      ({ entries }) =>
        entries.map(({ id: entry, threadId, opening, waits, isWithdrawn }) => ({
          id: entry,
          threadId,
          opening,
          waits: waits === true,
          isWithdrawn: isWithdrawn === true,
        })),
    ),
    settle: (entry: string) =>
      Context.get(services, ChatNotificationStore.ChatNotificationStore).changeSent((state) => [
        {
          ...state,
          entries: state.entries.map((known) =>
            known.id === entry ? { ...known, settledAt: DateTime.formatIso(now) } : known,
          ),
        },
        undefined,
      ]),
  };
});

it.effect("one chat waits for one thing at a time, and can take it back", () =>
  Effect.gen(function* () {
    const { send, entries } = yield* setUp;
    const first = yield* send("main", "Please sign the form.", { wait: true });
    expect(first.note).toContain("End your turn now");
    // Asked again without its id, it is still the same thing and no second row.
    expect((yield* send("main", "Please sign both forms.", { wait: true })).id).toBe(first.id);
    expect(yield* entries).toEqual([
      {
        id: "w1",
        threadId: "main",
        opening: "Please sign both forms.",
        waits: true,
        isWithdrawn: false,
      },
    ]);
    yield* send("main", "The office signed them.", { withdraw: true });
    expect(yield* entries).toMatchObject([{ id: "w1", waits: false, isWithdrawn: true }]);
    for (const mention of [{ withdraw: true }, { id: "w7" }] as Array<Partial<ChatMentionInput>>) {
      const refused = yield* Effect.flip(send("main", "Never mind.", mention));
      expect(refused.message).toContain("no such open notification");
    }
  }).pipe(Effect.scoped),
);

it.effect(
  "only updates what the user dealt with, and never brings it back under its old title",
  () =>
    Effect.gen(function* () {
      const { send, entries, settle } = yield* setUp;
      const title = "Can I file the form today?";
      const { id } = yield* send("main", "The form is ready.", { title, wait: true });
      yield* settle(id!);
      const refused = yield* Effect.flip(send("main", "Can I?", { id: id!, title, wait: true }));
      expect(refused.message).toContain("what is new");
      const updated = yield* send("main", "Filed.", { id: id!, title: "The form is filed" });
      expect(updated.note).toContain("this only updates it");
      expect(yield* entries).toMatchObject([{ id, opening: "Filed." }]);
      const asked = yield* send("main", "They want a copy.", {
        id: id!,
        title: "Can I send them a copy too?",
        wait: true,
      });
      expect(asked.note).toContain("send anything newer about it");
    }).pipe(Effect.scoped),
);

it.effect("news is never held back, and the same over and over stays one entry", () =>
  Effect.gen(function* () {
    const { send, entries, settle } = yield* setUp;
    const flights = Array.from({ length: 30 }, (_, index) => `Flight ${index + 1} has landed`);
    for (const title of flights) yield* send("main", title, { title });
    expect((yield* entries).map(({ opening }) => opening)).toEqual(flights);

    const again = yield* send("main", "Still flight 1.", { title: "Flight 1 has landed" });
    expect(again).toMatchObject({ id: "w1", note: expect.stringContaining("took its place") });
    expect(yield* entries).toHaveLength(30);
    // What waits for the user is not replaced by news, and another chat has entries of its own.
    yield* send("main", "Which gate?", { title: "Which gate do you want?", wait: true });
    yield* send("main", "Gates are open.", { title: "Which gate do you want?" });
    yield* send("worker", "Flight 1 landed.", { title: "Flight 1 has landed" });
    expect(yield* entries).toHaveLength(33);
    expect((yield* entries)[30]).toMatchObject({ opening: "Which gate?", waits: true });
    // Done with the first one, the user hears of the next.
    yield* settle("w1");
    expect((yield* send("main", "Landed again.", { title: "Flight 1 has landed" })).id).toBe("w34");
  }).pipe(Effect.scoped),
);

it.effect(
  "a thread another agent started can ask the user itself, here or on a linked machine",
  () =>
    Effect.gen(function* () {
      const { send, entries } = yield* setUp;
      const signIn = "Please sign in to the shop in this chat's browser.";
      expect((yield* send("worker", signIn, { title: "Can you sign in to the shop?" })).id).toBe(
        "w1",
      );
      const asked = yield* send("linked", "Please sign in.", { wait: true });
      expect(asked.note).toContain("End your turn now");
      expect(yield* entries).toMatchObject([
        { id: "w1", threadId: "worker", opening: signIn, waits: false },
        { id: "w2", threadId: "linked", waits: true },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("refuses a notification that no title makes easy to skim", () =>
  Effect.gen(function* () {
    const { send, entries } = yield* setUp;
    for (const title of ["", "Update: a form", "main: sign the form", "x".repeat(80)]) {
      const refused = yield* Effect.flip(send("main", "Please sign the form.", { title }));
      expect(refused.message).toContain("Not sent: ");
      expect(refused.message).toContain(NOTIFICATION_TITLE_RULE);
    }
    expect(yield* entries).toEqual([]);
    // Taking one away needs none.
    yield* send("main", "Please sign the form.", { wait: true });
    yield* send("main", "Done without you.", { title: "", withdraw: true });
  }).pipe(Effect.scoped),
);
