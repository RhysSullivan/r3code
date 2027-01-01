import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { openPushAlerts } from "../push/pushAlerts.ts";
import * as SeenMessages from "../push/SeenMessages.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { NO_WORK_DONE } from "../topicProjects/workDone.ts";
import * as AgentGroupStore from "./AgentGroupStore.ts";
import { type GroupMention, isoTime, mentionRows, wakeMessageId, withPost } from "./agentGroups.ts";
import * as GroupAnswers from "./groupAnswers.ts";

const START = Date.UTC(2026, 11, 31, 18, 0);
const author = ThreadId.make("baker");
const chat = ThreadId.make("group:bread");
type Post = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

const layer = Layer.mergeAll(AgentGroupStore.layer, SeenMessages.layer).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-group-answers-" }),
      ServerSettings.layerTest({ agentGroupsEnabled: true }),
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
    ).pipe(Layer.provideMerge(NodeServices.layer)),
  ),
);

/** A group where the baker told the user something, and they wrote back "Which flour?". */
const serve = Effect.fnUntraced(function* ({ isLinked = false, hasTwo = false } = {}) {
  yield* TestClock.setTime(START);
  const store = yield* AgentGroupStore.AgentGroupStore;
  const seen = yield* SeenMessages.SeenMessages;
  const judge = { says: { answered: [1], more: [] } as object | null };
  const posts = new Array<Post>();
  const runs = new Array<{ id: string; ordinal: number; status: string; completedAt: unknown }>();
  const messages = new Array<{ id: string; runId: string }>();
  const stops = new Array<object>();
  const sent = new Array<Extract<OrchestrationV2Command, { type: "message.dispatch" }>>();
  const engine = {
    getThreadShell: (id: ThreadId) =>
      Effect.succeed(
        isLinked && id === author
          ? null
          : {
              id,
              title: id,
              archivedAt: null,
              deletedAt: null,
              pendingRuntimeRequest: null,
              modelSelection: { instanceId: "codex", model: "small" },
            },
      ),
    getThreadRecords: (id: ThreadId) =>
      Effect.sync(() => ({
        messages,
        runs,
        subagents: [],
        turnItems: id === chat ? posts : stops,
      })),
    dispatch: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        if (command.type === "message.dispatch") sent.push(command);
      }),
  } as unknown as Parameters<typeof GroupAnswers.make>[0];
  const withModel = Effect.provideService(TextGenerators.TextGenerators, {
    runner: () =>
      Effect.succeed((request) =>
        TextGenerationOperations.decodeJsonReply(
          request,
          "test",
          judge.says === null ? "no idea" : JSON.stringify({ title: "", ...judge.says }),
        ),
      ),
    listModels: () => Effect.die("Unexpected model search"),
  });
  const answers = yield* GroupAnswers.make(engine);
  yield* store.add({
    id: "g1",
    threadId: chat,
    name: "Bread",
    purpose: "",
    private: false,
    createdAt: START,
    lastPostAt: START,
    recentPosts: [],
    mentions: [],
    members: [
      {
        threadId: author,
        handle: "baker",
        unread: 0,
        told: 0,
        ...(isLinked ? { environmentId: "workshop" as never } : {}),
      },
    ],
    left: [],
    wakes: [],
    privateRuns: [],
  });
  const post = Effect.fnUntraced(function* (
    id: string,
    text: string,
    by: ThreadId | undefined,
    more: { title?: string; quotes?: ReadonlySet<string> } = {},
  ) {
    yield* TestClock.adjust("1 second");
    const at = yield* DateTime.now;
    const messageId = MessageId.make(id);
    const item = {
      id: TurnItemId.make(id),
      type: "user_message",
      threadId: chat,
      messageId,
      text,
      startedAt: at,
      updatedAt: at,
      ...(by === undefined ? { createdBy: "user" } : { createdBy: "agent", senderThreadId: by }),
    } as unknown as Post;
    posts.push(item);
    yield* store.change("g1", (group) =>
      withPost(
        group,
        { id, text, author: by, at: DateTime.toEpochMillis(at), ...more },
        {
          from: by === undefined ? "the user" : "baker",
          now: DateTime.toEpochMillis(at),
          woken: new Set(),
        },
      ),
    );
    if (by !== undefined) yield* withModel(answers.follow("g1", item));
  });
  yield* post("news", "@user the bread is done", author, { title: "The bread is done" });
  if (hasTwo) yield* post("news-2", "@user the oven is off", author, { title: "The oven is off" });
  yield* post("reply", "Which flour?", undefined, { quotes: new Set(["news"]) });
  const rows = Effect.gen(function* () {
    const [group] = yield* store.groups;
    const all = mentionRows(group!);
    const row = all.findLast(({ settledAt }) => settledAt === undefined) ?? all.at(-1);
    const { alerts } = openPushAlerts(
      {
        chats: NO_WORK_DONE,
        projects: [],
        groups: all,
        cards: [],
        waits: [],
        shells: new Map(),
      },
      isoTime(DateTime.toEpochMillis(yield* DateTime.now)),
    );
    return { row, alerts: [...alerts.values()].map(({ title, messageId }) => [title, messageId]) };
  });
  return {
    judge,
    change: (edit: Parameters<typeof store.change>[1]) => store.change("g1", edit),
    post,
    rows,
    sent,
    seen,
    stops,
    sees: (id: string) => answers.followSeen({ threadId: chat, ids: [id] }),
    /** The turn that the user's reply woke, or the reminder. */
    turn: (
      status: string,
      messageId: string = wakeMessageId(0, { id: "g1" } as never, "reply", "baker"),
    ) =>
      Effect.map(DateTime.now, (completedAt) => {
        const known = messages.find(({ id }) => id === messageId);
        if (known !== undefined) {
          Object.assign(
            runs.find(({ id }) => id === known.runId)!,
            { status, completedAt },
          );
          return;
        }
        const id = `run-${runs.length + 1}`;
        messages.push({ id: messageId, runId: id });
        runs.push({ id, ordinal: runs.length + 1, status, completedAt });
      }),
    minutes: (count: number) =>
      Effect.forEach(Array.from({ length: count }), () =>
        TestClock.adjust("1 minute").pipe(Effect.andThen(withModel(answers.sweep))),
      ),
  };
});

it.effect("a post that answers the user comes back under their reply, 'on it' does not", () =>
  Effect.gen(function* () {
    const { judge, post, rows, turn, minutes, sent } = yield* serve();
    yield* turn("running");
    expect((yield* rows).alerts).toEqual([]);
    judge.says = { answered: [], more: [] };
    yield* post("on-it", "I'm on it", author);
    yield* minutes(3);
    expect((yield* rows).alerts).toEqual([]);
    judge.says = { answered: [1], more: [], title: "It is rye flour" };
    yield* post("rye", "Rye, from the mill.", author);
    yield* turn("completed");
    expect(yield* rows).toMatchObject({
      row: {
        openAt: "rye",
        text: "Rye, from the mill.",
        answers: { postId: "reply", text: "Which flour?" },
        title: "It is rye flour",
      },
      alerts: [["It is rye flour", "rye"]],
    });
    yield* minutes(3);
    expect((yield* rows).alerts).toHaveLength(1);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("one that promises more comes back once more, also when it was all it said", () =>
  Effect.gen(function* () {
    const { judge, post, rows, turn, minutes } = yield* serve();
    yield* turn("running");
    judge.says = { answered: [1], more: [1] };
    yield* post("rye", "Rye. I'll look up from where.", author);
    expect((yield* rows).row).toMatchObject({ openAt: "rye" });
    judge.says = { answered: [1], more: [] };
    yield* post("mill", "From the old mill.", author);
    expect(yield* rows).toMatchObject({
      row: { openAt: "mill", answers: { postId: "reply" } },
      alerts: [["An agent answered you", "mill"]],
    });
    yield* turn("completed");
    yield* minutes(3);
    expect((yield* rows).alerts).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a mention of the agent's own is the answer, and what was read needs no alert", () =>
  Effect.gen(function* () {
    const { post, rows, turn, minutes, seen } = yield* serve();
    yield* turn("running");
    yield* post("rye", "@user rye", author, { title: "It is rye flour" });
    expect(yield* rows).toMatchObject({
      row: { answers: { text: "Which flour?" } },
      alerts: [["It is rye flour", "rye"]],
    });
    yield* turn("completed");
    yield* minutes(3);
    expect((yield* rows).alerts).toHaveLength(1);

    yield* post("second", "And how long?", undefined, { quotes: new Set(["rye"]) });
    yield* TestClock.adjust("2 seconds");
    yield* seen.mark({ threadId: chat, ids: ["hour"] });
    yield* TestClock.setTime(Date.UTC(2026, 11, 31, 18, 30));
    yield* seen.mark({ threadId: chat, ids: ["hour"] });
    yield* TestClock.setTime(Date.UTC(2026, 11, 31, 18, 20));
    yield* post("hour", "An hour.", author);
    expect((yield* rows).alerts).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("no answer is asked for once, and then the user hears of it", () =>
  Effect.gen(function* () {
    const { rows, turn, minutes, sent, post, change } = yield* serve();
    yield* turn("running");
    yield* minutes(5);
    // That another agent did not answer either tells them nothing about this one.
    const other = ThreadId.make("miller");
    yield* change((group) => {
      const [{ owed, ...mention }] = group.mentions as [GroupMention];
      const at = "2030-01-01T00:00:00.000Z";
      return {
        ...group,
        mentions: [
          ...group.mentions,
          {
            ...mention,
            postId: MessageId.make("reply-2"),
            by: { ...mention.by, threadId: other },
            updatedAt: at,
            settledAt: at,
            owed: { ...owed!, gaveUpAt: at },
          },
        ],
      };
    });
    expect(sent).toEqual([]);
    yield* turn("failed");
    yield* minutes(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('They wrote: "Which flour?"');
    yield* turn("running", sent[0]!.messageId);
    yield* minutes(3);
    yield* turn("completed", sent[0]!.messageId);
    yield* minutes(3);
    expect(sent).toHaveLength(1);
    expect(yield* rows).toMatchObject({
      row: { openAt: "news", answers: { postId: "reply", isMissing: true } },
      alerts: [["It stopped before it answered you", "news"]],
    });
    yield* post("rye", "Rye after all.", author);
    expect((yield* rows).alerts).toEqual([["An agent answered you", "rye"]]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("the user's own Stop ends the wait", () =>
  Effect.gen(function* () {
    const { rows, turn, minutes, sent, stops } = yield* serve();
    yield* turn("interrupted");
    stops.push({ type: "run_interrupt_request", status: "completed" });
    yield* minutes(5);
    expect(sent).toEqual([]);
    expect((yield* rows).alerts).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("an agent on another machine gets two hours before the user hears of it", () =>
  Effect.gen(function* () {
    const { rows, minutes, sent } = yield* serve({ isLinked: true });
    yield* minutes(100);
    expect((yield* rows).alerts).toEqual([]);
    yield* minutes(25);
    expect(sent).toEqual([]);
    expect((yield* rows).alerts).toEqual([["It stopped before it answered you", "news"]]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each([
  { isBoth: true, reminders: 0 },
  { isBoth: false, reminders: 1 },
])("a mention that answers one reply is never shown for another too: %j", ({ isBoth, reminders }) =>
  Effect.gen(function* () {
    const { judge, post, rows, turn, minutes, sent } = yield* serve({ hasTwo: true });
    yield* post("reply-2", "Since when?", undefined, { quotes: new Set(["news-2"]) });
    yield* turn("running");
    judge.says = { answered: isBoth ? [1] : [], more: [] };
    yield* post("noon", "@user since noon", author, { title: "Off since noon" });
    yield* turn("completed");
    yield* minutes(1);
    expect((yield* rows).alerts).toEqual([["Off since noon", "noon"]]);
    expect((yield* rows).row?.answers?.postId).toBe("reply-2");
    expect(sent).toHaveLength(reminders);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("an 'on it' that nothing follows never becomes the answer", () =>
  Effect.gen(function* () {
    const { judge, post, rows, turn, minutes, sent } = yield* serve();
    yield* turn("running");
    judge.says = { answered: [], more: [] };
    yield* post("on-it", "I'm on it", author);
    yield* turn("completed");
    yield* minutes(1);
    expect((yield* rows).alerts).toEqual([]);
    expect(sent).toHaveLength(1);
    yield* turn("failed", sent[0]!.messageId);
    yield* minutes(5);
    // They were told something, so "no answer" would be wrong.
    expect((yield* rows).alerts).toEqual([]);
    expect(sent).toHaveLength(1);
    judge.says = { answered: [1], more: [] };
    yield* post("rye", "Rye, from the mill.", author);
    expect((yield* rows).alerts).toEqual([["An agent answered you", "rye"]]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("an answer they read a moment later, as it came in, is dealt with", () =>
  Effect.gen(function* () {
    const { post, rows, turn, sees } = yield* serve();
    yield* turn("running");
    yield* post("rye", "Rye.", author);
    expect((yield* rows).alerts).toHaveLength(1);
    yield* TestClock.adjust("3 seconds");
    yield* sees("rye");
    expect((yield* rows).alerts).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
