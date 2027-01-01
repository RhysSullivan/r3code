import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { openPushAlerts } from "../push/pushAlerts.ts";
import * as SeenMessages from "../push/SeenMessages.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import * as ReplyAnswers from "./ReplyAnswers.ts";
import type { ThreadReads } from "./TopicProjectResponsibilities.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import * as TopicProjectWorkDone from "./TopicProjectWorkDone.ts";
import {
  announce,
  changeActivity,
  latestNotifications,
  type WorkDoneNews,
  type WorkDoneState,
  workDonePage,
} from "./workDone.ts";

const threadId = ThreadId.make("chat");
const callerId = ThreadId.make("caller");
const START = Date.UTC(2026, 11, 31, 18, 0);
type Fields = Readonly<Record<string, unknown>>;

/** One chat as its records have it, with the server's own parts around it. */
const serve = Effect.fnUntraced(function* ({ isCaptain = false, isWorker = false } = {}) {
  const services = yield* Layer.build(
    Layer.mergeAll(TopicProjectStore.layer, ChatNotificationStore.layer, SeenMessages.layer).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-reply-answers-" }),
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
  );
  yield* TestClock.setTime(START);
  const projects = Context.get(services, TopicProjectStore.TopicProjectStore);
  const chats = Context.get(services, ChatNotificationStore.ChatNotificationStore);
  const seen = Context.get(services, SeenMessages.SeenMessages);
  const { slug } = yield* projects.create({ name: "Garden" });
  if (isCaptain) yield* projects.update(slug, { coordinatorThreadId: threadId });
  /** What the small model says, or null while none can answer. */
  const judge = {
    says: { answered: [1], more: [] } as Fields | null,
    /** Only an agent's message with these words in it is an answer. */
    only: "",
    asked: new Array<string>(),
  };
  const caller = { id: callerId, archivedAt: null as DateTime.Utc | null, deletedAt: null };
  const shell = {
    id: threadId,
    title: "Painting",
    createdBy: isWorker ? "agent" : "user",
    lineage: isWorker
      ? { relationshipToParent: "subagent", parentThreadId: callerId }
      : { relationshipToParent: null, parentThreadId: null },
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    modelSelection: { instanceId: "codex", model: "small" },
    captain: isCaptain ? { promotedAt: "2026-12-01T00:00:00.000Z" } : undefined,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: new Array<Fields>(),
  } as Record<string, unknown>;
  const runs = new Map<string, Fields>();
  const items = new Map<string, Fields>();
  let ordinal = 0;
  const subagents = new Map<string, Fields>();
  const sent = new Array<Extract<OrchestrationV2Command, { type: "message.dispatch" }>>();
  const line = { isCut: false };
  const threads = {
    getThreadShell: (id: ThreadId) => {
      if (id === callerId) return Effect.succeed(caller);
      const all = [...runs.values()];
      const active = all.find(({ status }) => status === "running");
      return Effect.succeed({
        ...shell,
        updatedAt: DateTime.makeUnsafe(START + all.length + items.size),
        latestRunId: all.at(-1)?.id ?? null,
        activeRunId: active?.id ?? null,
      });
    },
    getThreadRecords: (
      _: ThreadId,
      __: unknown,
      filter: {
        readonly turnItemIds?: ReadonlyArray<string>;
        readonly turnItemTypes?: ReadonlyArray<string>;
        readonly turnItemRunIds?: ReadonlyArray<string>;
      } = {},
    ) =>
      Effect.sync(() => ({
        runs: [...runs.values()],
        subagents: [...subagents.values()],
        turnItems: [...items.values()].filter(
          ({ id, type, runId }) =>
            filter.turnItemIds?.includes(id as string) !== false &&
            filter.turnItemTypes?.includes(type as string) !== false &&
            filter.turnItemRunIds?.includes(runId as string) !== false,
        ),
      })),
  } as unknown as ThreadReads<never>;
  const inServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideContext(services),
      Effect.provideService(TextGenerators.TextGenerators, {
        runner: () =>
          Effect.succeed((request) => {
            judge.asked.push(request.prompt);
            return TextGenerationOperations.decodeJsonReply(
              request,
              "test",
              judge.says === null
                ? "no idea"
                : JSON.stringify({
                    title: "",
                    ...judge.says,
                    ...(request.prompt.split("The agent's message:")[1]?.includes(judge.only)
                      ? {}
                      : { answered: [], more: [] }),
                  }),
            );
          }),
        listModels: () => Effect.die("Unexpected model search"),
      }),
    );
  const answers = yield* inServices(
    ReplyAnswers.make(threads, (command) =>
      line.isCut
        ? Effect.fail("unreachable")
        : Effect.sync(() => {
            if (command.type === "message.dispatch") sent.push(command);
          }),
    ),
  );
  const change = (edit: (state: WorkDoneState) => WorkDoneState) =>
    inServices(TopicProjectWorkDone.changeIn(threadId, edit));
  const state = inServices(TopicProjectWorkDone.readIn(threadId));
  const event = (type: string, payload: Fields) =>
    ({ type, threadId, payload }) as unknown as OrchestrationV2DomainEvent;

  const item = Effect.fnUntraced(function* (id: string, fields: Fields) {
    const at = yield* DateTime.now;
    const full = {
      id,
      threadId,
      ordinal: (ordinal += 1),
      status: "completed",
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      ...fields,
    };
    items.set(id, full);
    const written = event("turn-item.updated", full);
    const spoken = TopicProjectWorkDone.spokenItem(written);
    if (spoken?.type === "user_message") yield* inServices(TopicProjectWorkDone.moveReply(spoken));
    if (spoken !== undefined) yield* inServices(TopicProjectWorkDone.follow(threads, spoken));
    yield* TestClock.adjust("1 second");
    return written;
  });
  const run = Effect.fnUntraced(function* (id: string, status: string, fields: Fields = {}) {
    const at = yield* DateTime.now;
    const full = {
      ordinal: runs.size + 1,
      userMessageId: `message-${id}`,
      requestedAt: at,
      startedAt: at,
      ...runs.get(id),
      id,
      status,
      completedAt: status === "running" ? null : at,
      ...fields,
    };
    runs.set(id, full);
    if (status !== "running") yield* inServices(answers.follow(event("run.updated", full)));
  });
  const toolName = isCaptain ? "message_user" : "send_to_user";
  return {
    judge,
    caller,
    shell,
    subagents,
    sent,
    line,
    run,
    state,
    mark: (id: string) => seen.mark({ threadId, ids: [id] }),
    sees: (id: string) => inServices(answers.followSeen({ threadId, ids: [id] })),
    /** A minute goes by, and it looks again. */
    minutes: (count: number) =>
      Effect.forEach(Array.from({ length: count }), () =>
        TestClock.adjust("1 minute").pipe(Effect.andThen(inServices(answers.sweep))),
      ),
    notify: Effect.fnUntraced(function* (
      title: string,
      runId: string,
      more: Partial<WorkDoneNews> = {},
      /** A restart came before anything looked at it. */
      isMissed = false,
    ) {
      const now = DateTime.formatIso(yield* DateTime.now);
      let workDoneId = "";
      yield* change((before) => {
        const next = announce(
          before,
          { threadId, text: `${title} More.`, title, isInProgress: false, ...more },
          now,
        )!;
        workDoneId = next.id;
        return next.state;
      });
      const written = yield* item(`sent-${title}${more.id === undefined ? "" : " again"}`, {
        type: "dynamic_tool",
        toolName,
        runId,
        output: { sentMessage: `${title} More.`, workDoneId },
      });
      if (!isMissed) yield* inServices(answers.follow(written));
      return workDoneId;
    }),
    settle: Effect.fnUntraced(function* (id: string) {
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* change((before) =>
        changeActivity(before, { type: "settle", workDone: [id], responsibilities: [] }, at),
      );
      yield* TestClock.adjust("1 second");
    }),
    reply: (title: string, runId: string, text: string, fields: Fields = {}) =>
      item(`reply-${text}`, {
        type: "user_message",
        messageId: MessageId.make(`message-reply-${text}`),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        attachments: [],
        runId,
        text: `${serializeAssistantCitation({
          version: 1,
          environmentId: EnvironmentId.make("local"),
          threadId,
          messageId: MessageId.make(title),
          text: "Some",
          start: 0,
          end: 4,
          prefix: "",
          suffix: "",
        })} ${text}`,
        ...fields,
      }),
    /** What the agent sends the user with its tool, without a mention. */
    says: Effect.fnUntraced(function* (text: string, runId: string) {
      const written = yield* item(`said-${text}`, {
        type: "dynamic_tool",
        toolName,
        runId,
        output: { sentMessage: text },
      });
      yield* inServices(answers.follow(written));
      return written;
    }),
    writes: (text: string, runId: string) =>
      item(`said-${text}`, {
        type: "assistant_message",
        messageId: MessageId.make(`message-said-${text}`),
        streaming: false,
        runId,
        text,
      }),
    follow: (written: OrchestrationV2DomainEvent) => inServices(answers.follow(written)),
    /** What another agent writes here, which begins a turn or comes into one. */
    agentWrites: (text: string, runId: string) =>
      item(`agent-${text}`, {
        type: "user_message",
        messageId: MessageId.make(`message-agent-${text}`),
        createdBy: "agent",
        creationSource: "mcp",
        inputIntent: "turn_start",
        attachments: [],
        runId,
        text,
      }),
    /** Every message that came into their Notifications, in order. */
    told: Effect.map(state, ({ entries }) =>
      entries
        .flatMap(({ messages }) => messages)
        .filter(({ type }) => type === "news")
        .toSorted((left, right) => left.at.localeCompare(right.at))
        .map(({ itemId }) => itemId),
    ),
    /** What the user writes without quoting anything. */
    asks: (text: string, runId: string, fields: Fields = {}) =>
      item(`asked-${text}`, {
        type: "user_message",
        messageId: MessageId.make(`message-asked-${text}`),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        attachments: [],
        runId,
        text,
        ...fields,
      }),
    /** What no agent is known to have. */
    waiting: inServices(TopicProjectWorkDone.listUnread),
    takeBack: (id: string) =>
      inServices(TopicProjectWorkDone.takeBack(threadId, TurnItemId.make(id))),
    item,
    /** The rows that stand open, and what the phone would be alerted to, by its key. */
    open: Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const current = yield* state;
      const { alerts } = openPushAlerts(
        {
          chats: current,
          projects: [],
          groups: [],
          cards: [],
          waits: [],
          shells: new Map([[threadId, { archivedAt: null, settledOverride: null }]]),
        },
        now,
      );
      return {
        rows: workDonePage(current, { list: "active", now }).entries.map(
          ({ title, opening, answer }) => ({ says: title ?? opening, answer }),
        ),
        alerts: [...alerts.values()].map(({ title, messageId, urgency }) => ({
          title,
          messageId,
          urgency,
        })),
        sent: chats.sent,
      };
    }),
  };
});

it.effect("an answer in an ordinary chat comes back under the reply, once its turn ends", () =>
  Effect.gen(function* () {
    const { run, notify, reply, writes, open, state, judge } = yield* serve();
    judge.says = { answered: [1], more: [], title: "The gate is signal red" };
    yield* run("r1", "running");
    yield* notify("The gate is painted", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    expect((yield* open).rows).toEqual([]);
    yield* writes("Let me look.", "r2");
    yield* writes("Signal red, RAL 3001.", "r2");
    expect((yield* open).rows).toEqual([]);
    yield* run("r2", "completed");
    const { rows, alerts } = yield* open;
    expect(rows).toEqual([
      {
        says: "The gate is signal red",
        answer: { itemId: "said-Signal red, RAL 3001.", replyId: "reply-Which red?" },
      },
    ]);
    // The phone opens the plain message, and says of it what the list does.
    expect(alerts).toEqual([
      {
        title: "The gate is signal red",
        messageId: "message-said-Signal red, RAL 3001.",
        urgency: "news",
      },
    ]);
    expect(judge.asked).toHaveLength(1);
    expect((yield* state).entries).toHaveLength(1);

    // Another round goes on from the answer, by the id its chat quotes it with.
    yield* run("r3", "running");
    yield* reply("message-said-Signal red, RAL 3001.", "r3", "Two coats?");
    expect((yield* open).rows).toEqual([]);
    // No model has a line for it, so how it begins has to do.
    judge.says = null;
    yield* writes("Yes, two.", "r3");
    yield* run("r3", "completed");
    expect((yield* open).rows).toMatchObject([
      { says: "Yes, two.", answer: { replyId: "reply-Two coats?" } },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("a captain's 'on it' stays quiet, and the result comes back once", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, judge, subagents, state } = yield* serve({
      isCaptain: true,
    });
    yield* run("r1", "running");
    yield* notify("Paint it red?", "r1", { waits: true });
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-Paint it red?", "r2", "Yes");
    judge.says = { answered: [], more: [] };
    yield* says("On it.", "r2");
    expect(judge.asked.at(-1)).toContain('the user wrote: "Yes"');
    const task = { id: "t1", runId: "r2", childThreadId: "worker", completionWake: "always" };
    subagents.set("t1", { ...task, status: "running", startedAt: null });
    yield* run("r2", "completed");
    expect((yield* open).alerts).toEqual([]);

    // Something else it says meanwhile is no answer to that.
    yield* run("other", "running");
    yield* says("The fence is up.", "other");
    yield* run("other", "completed");
    expect((yield* open).alerts).toEqual([]);

    subagents.set("t1", { ...task, status: "completed", startedAt: null });
    yield* run("r3", "running");
    const { rows } = yield* open;
    expect(rows).toEqual([]);
    judge.says = { answered: [1], more: [], title: "The gate is red" };
    const told = yield* says("It is red now.", "r3");
    expect((yield* open).rows).toMatchObject([
      { says: "The gate is red", answer: { replyId: "reply-Yes" } },
    ]);
    expect((yield* open).alerts).toMatchObject([{ title: "The gate is red" }]);
    yield* run("r3", "completed");
    expect((yield* open).alerts).toHaveLength(1);
    expect((yield* state).entries).toMatchObject([{ messages: expect.anything() }]);
    expect((yield* state).entries[0]!.owed).toBeUndefined();
    expect(told).toBeDefined();
  }).pipe(Effect.scoped),
);

it.effect("an answer that promises more comes back once more with the rest", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, judge } = yield* serve({ isCaptain: true });
    yield* run("r1", "running");
    yield* notify("The trip is booked", "r1");
    yield* run("r2", "running");
    yield* reply("sent-The trip is booked", "r2", "What does it cost, and is a window free?");
    judge.says = { answered: [1], more: [1] };
    yield* says("300 dollars. I ask about the window.", "r2");
    const first = yield* open;
    expect(first.alerts).toHaveLength(1);
    judge.says = { answered: [1], more: [] };
    yield* says("You have a window seat.", "r2");
    const then = yield* open;
    expect(then.rows).toHaveLength(1);
    expect(then.rows).toMatchObject([
      {
        says: "You have a window seat.",
        answer: { replyId: "reply-What does it cost, and is a window free?" },
      },
    ]);
    expect(then.alerts).not.toEqual(first.alerts);
    yield* run("r2", "completed");
    expect(yield* open).toMatchObject({ rows: then.rows, alerts: then.alerts });
  }).pipe(Effect.scoped),
);

it.effect("a mention of the agent's own is the answer, and never a second one", () =>
  Effect.gen(function* () {
    const { run, notify, reply, writes, open, judge, state } = yield* serve();
    yield* run("r1", "running");
    const id = yield* notify("The gate is painted", "r1");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Is it dry?");
    // Under the id of what they replied to it comes back, also with the same title.
    yield* notify("The gate is painted", "r2", { id, text: "Dry." });
    yield* writes("I told you in your notifications.", "r2");
    yield* run("r2", "completed");
    expect((yield* open).rows).toMatchObject([
      { says: "The gate is painted", answer: { replyId: "reply-Is it dry?" } },
    ]);

    // As a new one it takes the reply with it.
    yield* run("r3", "running");
    yield* reply("sent-The gate is painted again", "r3", "And the door?");
    judge.says = { answered: [1], more: [] };
    yield* notify("The door dries until noon", "r3");
    yield* writes("Sent.", "r3");
    yield* run("r3", "completed");
    expect((yield* open).rows).toMatchObject([
      { says: "The door dries until noon", answer: { replyId: "reply-And the door?" } },
    ]);
    expect((yield* open).alerts).toHaveLength(1);
    expect((yield* state).entries.every(({ owed }) => owed === undefined)).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("a captain's word on something else under the same title does not use up the reply", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, sent, minutes, judge, state } = yield* serve({
      isCaptain: true,
    });
    yield* run("r1", "running");
    const id = yield* notify("Four details of the garden", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-Four details of the garden", "r2", "The gate has to look better");
    judge.says = { answered: [], more: [] };
    yield* says("I'm having it painted again.", "r2");
    yield* notify("Eight details of the garden", "r2", { id });
    // It still knows what they had replied to.
    expect(judge.asked.at(-1)).toContain("Four details of the garden More.");
    expect((yield* open).rows).toEqual([
      { says: "Eight details of the garden", answer: undefined },
    ]);
    judge.says = { answered: [1], more: [] };
    yield* notify("Is the gate better now?", "r2");
    yield* run("r2", "completed");
    yield* minutes(3);
    expect((yield* open).rows).toMatchObject([
      { says: "Is the gate better now?", answer: { replyId: "reply-The gate has to look better" } },
      { says: "Eight details of the garden" },
    ]);
    expect(sent).toEqual([]);
    expect((yield* state).entries.every(({ owed }) => owed === undefined)).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect(
  "a reply that asks for two things gets both answers, also when the first is a mention",
  () =>
    Effect.gen(function* () {
      const { run, notify, reply, says, open, sent, minutes, judge } = yield* serve({
        isCaptain: true,
      });
      yield* run("r1", "running");
      yield* notify("Two questions for today", "r1");
      yield* run("r1", "completed");
      yield* run("r2", "running");
      yield* reply("sent-Two questions for today", "r2", "Cancel the course, and mute the mails");
      judge.says = { answered: [1], more: [1] };
      yield* notify("The mails are muted", "r2");
      judge.says = { answered: [1], more: [] };
      yield* says("The course is cancelled.", "r2");
      yield* run("r2", "completed");
      yield* minutes(3);
      const replyId = "reply-Cancel the course, and mute the mails";
      expect((yield* open).rows).toMatchObject([
        { says: "The course is cancelled.", answer: { replyId } },
        { says: "The mails are muted", answer: { replyId } },
      ]);
      expect(sent).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "after a restart, the answer is still told apart from other news under the old title",
  () =>
    Effect.gen(function* () {
      const { run, notify, reply, open, minutes } = yield* serve({ isCaptain: true });
      yield* run("r1", "running");
      const id = yield* notify("Four details of the garden", "r1");
      yield* run("r1", "completed");
      yield* run("r2", "running");
      yield* reply("sent-Four details of the garden", "r2", "The gate has to look better");
      yield* notify("Eight details of the garden", "r2", { id }, true);
      yield* notify("Is the gate better now?", "r2", {}, true);
      yield* run("r2", "completed");
      yield* minutes(2);
      expect((yield* open).rows).toEqual([
        {
          says: "Is the gate better now?",
          answer: expect.objectContaining({ replyId: "reply-The gate has to look better" }),
        },
        { says: "Eight details of the garden", answer: undefined },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("the second part comes back under a title that the user already put away", () =>
  Effect.gen(function* () {
    const { run, notify, reply, open, judge, settle } = yield* serve({ isCaptain: true });
    yield* run("r1", "running");
    yield* notify("Two questions for today", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-Two questions for today", "r2", "Cancel the course, and mute the mails");
    judge.says = { answered: [1], more: [1] };
    const id = yield* notify("The mails are muted", "r2");
    yield* settle(id);
    expect((yield* open).rows).toEqual([]);
    judge.says = { answered: [1], more: [] };
    yield* notify("The course is cancelled", "r2", { id });
    expect((yield* open).rows).toMatchObject([
      {
        says: "The course is cancelled",
        answer: { replyId: "reply-Cancel the course, and mute the mails" },
      },
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "'no answer' is never claimed once they were told anything, and the result still comes",
  () =>
    Effect.gen(function* () {
      const { run, notify, reply, says, open, sent, minutes, judge } = yield* serve({
        isCaptain: true,
      });
      yield* run("r1", "running");
      yield* notify("The gate is painted", "r1");
      yield* run("r1", "completed");
      yield* run("r2", "running");
      yield* reply("sent-The gate is painted", "r2", "Which red?");
      judge.says = { answered: [], more: [] };
      yield* says("I'm having it looked up; you get the name here.", "r2");
      yield* run("r2", "completed");
      yield* minutes(6);
      expect(sent).toHaveLength(1);
      expect((yield* open).rows).toEqual([]);
      judge.says = { answered: [1], more: [] };
      yield* run("r3", "running");
      yield* says("Signal red.", "r3");
      yield* run("r3", "completed");
      expect((yield* open).rows).toMatchObject([
        { says: "Signal red.", answer: { replyId: "reply-Which red?" } },
      ]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  { toolName: "mcp__t3-code__t3_thread_send", threadId: "painter", reminders: 0 },
  { toolName: "mcp__t3-code__t3_thread_send", threadId: "another project", reminders: 0 },
  { toolName: "mcp__t3-code__t3_thread_send", threadId: "finished", reminders: 1 },
  { toolName: "mcp__t3-code__t3_thread_send", threadId: "gone", isError: true, reminders: 1 },
  { toolName: "mcp__t3-code__schedule_task", reminders: 0 },
  { toolName: "mcp__t3-code__schedule_task", isError: true, reminders: 1 },
  { toolName: "mcp__t3-code__schedule_task", enabled: false, reminders: 1 },
])("work that a captain passes on is under way: %j", ({ toolName, isError, reminders, ...input }) =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, sent, minutes, judge, item, subagents } = yield* serve({
      isCaptain: true,
    });
    yield* run("r1", "running");
    yield* notify("The gate is painted", "r1");
    subagents.set("t1", {
      id: "t1",
      runId: "r1",
      childThreadId: "painter",
      completionWake: "always",
      status: "running",
      startedAt: DateTime.makeUnsafe(START),
    });
    subagents.set("t2", {
      id: "t2",
      runId: "r1",
      childThreadId: "finished",
      completionWake: "always",
      status: "completed",
      startedAt: DateTime.makeUnsafe(START),
    });
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Make it green");
    judge.says = { answered: [], more: [] };
    yield* says("Got it, it becomes green. You get a picture.", "r2");
    yield* item("passed-on", {
      type: "dynamic_tool",
      toolName,
      runId: "r2",
      input: { ...input, message: "Make it green" },
      output: isError === true ? { isError } : {},
    });
    yield* run("r2", "completed");
    yield* minutes(30);
    expect(sent).toHaveLength(reminders);
    expect((yield* open).rows).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a reply without an answer is asked for once, and then the user hears of it", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, sent, minutes, state } = yield* serve();
    yield* run("r1", "running");
    yield* notify("The gate is painted", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    // Its provider broke off. What goes on by itself gets the time to.
    yield* run("r2", "failed");
    expect(sent).toEqual([]);
    yield* minutes(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ createdBy: "agent", creationSource: "server" });
    expect(sent[0]!.text).toContain('They wrote: "Which red?"');
    yield* run("r3", "running", { userMessageId: sent[0]!.messageId });
    yield* minutes(3);
    expect(sent).toHaveLength(1);
    yield* run("r3", "failed");
    yield* minutes(2);
    expect(sent).toHaveLength(1);
    expect(yield* open).toMatchObject({
      rows: [
        {
          says: "It stopped before it answered you",
          answer: {
            itemId: "sent-The gate is painted",
            replyId: "reply-Which red?",
            isMissing: true,
          },
        },
      ],
      alerts: [
        { title: "It stopped before it answered you", messageId: "sent-The gate is painted" },
      ],
    });
    yield* minutes(3);
    expect((yield* open).alerts).toHaveLength(1);

    // One that comes after all takes its place.
    yield* run("r4", "running");
    yield* says("Signal red.", "r4");
    yield* run("r4", "completed");
    expect((yield* open).rows).toMatchObject([
      { says: "Signal red.", answer: { replyId: "reply-Which red?" } },
    ]);
    const [entry] = (yield* state).entries;
    expect(entry!.messages.filter(({ itemId }) => itemId === "reply-Which red?")).toMatchObject([
      { type: "reply" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("a model at its limit is told at once, unless it goes on soon", () =>
  Effect.gen(function* () {
    const { run, notify, reply, open, sent, minutes, shell } = yield* serve();
    yield* run("r1", "completed");
    yield* notify("The gate is painted", "r1");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    const limitFor = (minutesLeft: number) =>
      Object.assign(shell, {
        lastErrorClass: "usage_limit",
        usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(START + minutesLeft * 60_000)),
        limitRecovery: { autoResume: true },
      });
    limitFor(20);
    yield* run("r2", "failed");
    expect((yield* open).rows).toEqual([]);
    limitFor(300);
    yield* minutes(1);
    expect((yield* open).rows).toMatchObject([
      { says: "No answer yet: its model is at its limit" },
    ]);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("the user's own Stop ends the wait, an agent's does not", () =>
  Effect.gen(function* () {
    const { run, notify, reply, item, open, sent, minutes, state } = yield* serve();
    yield* run("r1", "completed");
    yield* notify("The gate is painted", "r1");
    const stop = Effect.fnUntraced(function* (runId: string, by: Fields) {
      yield* run(runId, "running");
      yield* reply("sent-The gate is painted", runId, `Red ${runId}`);
      yield* item(`stop-${runId}`, { type: "run_interrupt_request", runId, message: "", ...by });
      yield* run(runId, "interrupted");
      yield* minutes(3);
    });
    yield* stop("r2", {});
    expect(sent).toEqual([]);
    expect((yield* state).entries[0]!.owed).toBeUndefined();
    yield* stop("r3", { stoppedBy: { threadId: "captain" } });
    expect(sent).toHaveLength(1);
    expect((yield* open).rows).toMatchObject([{ says: "It stopped before it answered you" }]);
  }).pipe(Effect.scoped),
);

it.effect("what the user reads as it comes in needs no notification", () =>
  Effect.gen(function* () {
    const { run, notify, reply, writes, open, mark, sees } = yield* serve();
    yield* run("r1", "completed");
    yield* notify("The gate is painted", "r1");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    yield* writes("Signal red.", "r2");
    yield* mark("message-said-Signal red.");
    yield* run("r2", "completed");
    expect(yield* open).toMatchObject({ rows: [], alerts: [] });

    // Their screen says so a moment after it came, or only much later when they open it.
    for (const [text, later, left] of [
      ["Two coats.", "2 seconds", 0],
      ["Until noon.", "3 minutes", 1],
    ] as const) {
      const runId = `run ${text}`;
      yield* run(runId, "running");
      yield* reply("sent-The gate is painted", runId, `And? ${text}`);
      yield* writes(text, runId);
      yield* run(runId, "completed");
      expect((yield* open).rows).toHaveLength(1);
      yield* TestClock.adjust(later);
      yield* sees(`message-said-${text}`);
      expect((yield* open).rows).toHaveLength(left);
    }
  }).pipe(Effect.scoped),
);

it.effect("a reply into a turn that goes on for long gets its answer before the end", () =>
  Effect.gen(function* () {
    const { run, notify, reply, writes, follow, open, judge } = yield* serve();
    yield* run("r1", "running");
    yield* notify("The gate is painted", "r1");
    yield* reply("sent-The gate is painted", "r1", "Which red?", { inputIntent: "steer" });
    const waits = yield* Effect.forkChild(follow(yield* writes("Signal red.", "r1")));
    // It reads its files first, and only then waits.
    yield* Effect.raceFirst(
      Fiber.join(waits),
      TestClock.adjust("5 seconds").pipe(
        Effect.andThen(TestClock.withLive(Effect.sleep("5 millis"))),
        Effect.forever,
      ),
    );
    expect((yield* open).rows).toMatchObject([{ says: "Signal red." }]);
    expect(judge.asked).toHaveLength(1);
    // What the turn says about its own work at the end is not about their reply any more.
    yield* writes("The fence is done too.", "r1");
    yield* run("r1", "completed");
    expect((yield* open).rows).toMatchObject([{ says: "Signal red." }]);
  }).pipe(Effect.scoped),
);

it.effect("without a model, what is sent in the turn of the reply counts as its answer", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, judge } = yield* serve({ isCaptain: true });
    yield* run("r1", "completed");
    yield* notify("The gate is painted", "r1");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    judge.says = null;
    yield* says("Signal red.", "r2");
    expect((yield* open).rows).toMatchObject([{ says: "Signal red." }]);
    yield* run("r2", "completed");
    expect((yield* open).alerts).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("replies from before this say nothing, however long they had no answer", () =>
  Effect.gen(function* () {
    const { run, notify, reply, open, sent, minutes, state } = yield* serve();
    yield* run("r1", "completed");
    yield* notify("The gate is painted", "r1");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    const [entry] = (yield* state).entries;
    expect(entry!.owed).toMatchObject({ itemId: TurnItemId.make("reply-Which red?") });
    yield* notify("The gate is painted twice", "r2", { id: entry!.id });
    yield* run("r2", "failed");
    // An older version kept the reply and nothing about what it is owed. It is told of again.
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    yield* minutes(5);
    expect(sent).toEqual([]);
    expect((yield* open).rows).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("nothing a broken-off turn said on its way becomes the answer, unless it is one", () =>
  Effect.gen(function* () {
    const { run, notify, reply, writes, open, sent, minutes, judge } = yield* serve();
    yield* run("r1", "running");
    yield* notify("The gate is painted", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    judge.says = { answered: [], more: [] };
    yield* writes("On it, let me check.", "r2");
    yield* writes("Checking the shed log now.", "r2");
    yield* run("r2", "failed");
    yield* minutes(1);
    expect((yield* open).alerts).toEqual([]);
    expect(sent).toHaveLength(1);
    const asked = judge.asked.length;
    yield* minutes(3);
    expect(judge.asked).toHaveLength(asked);
  }).pipe(Effect.scoped),
);

it.effect("a captain's 'on it' that nothing follows never becomes the answer", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, sent, minutes, judge, item } = yield* serve({
      isCaptain: true,
    });
    yield* run("r1", "running");
    yield* notify("The gate is painted", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    judge.says = { answered: [], more: [] };
    yield* says("On it.", "r2");
    yield* run("r2", "completed");
    yield* minutes(1);
    expect((yield* open).alerts).toEqual([]);
    // It did send something, so it is told which words of theirs that does not answer.
    expect(sent).toMatchObject([{ text: expect.stringContaining("Which red?") }]);
    expect(sent[0]?.text).not.toContain("without calling");
    // The result that no event told of, as after a restart, is found where it was said.
    judge.says = { answered: [1], more: [] };
    yield* item("said-late", {
      type: "dynamic_tool",
      toolName: "message_user",
      runId: "r2",
      output: { sentMessage: "Signal red." },
    });
    yield* minutes(1);
    expect(yield* open).toMatchObject({
      rows: [{ says: "Signal red." }],
      alerts: [{ title: "An agent answered you" }],
    });
  }).pipe(Effect.scoped),
);

it.effect.each([
  // Its own reminder already asked for the answer, so the user is told now.
  { status: "completed", reminders: 0, alerts: ["It stopped before it answered you"] },
  // After a turn that broke off, that reminder was only about the list.
  { status: "failed", reminders: 1, alerts: [] },
])(
  "a captain silent after its reminder on a $status turn is asked $reminders times more",
  ({ status, reminders, alerts }) =>
    Effect.gen(function* () {
      const { run, notify, reply, open, sent, minutes } = yield* serve({ isCaptain: true });
      yield* run("r1", "running");
      yield* notify("The gate is painted", "r1");
      yield* run("r1", "completed");
      yield* run("r2", "running");
      yield* reply("sent-The gate is painted", "r2", "Which red?");
      yield* run("r2", status);
      yield* run("r3", "running", { userMessageId: "message:captain-unanswered:r2" });
      yield* run("r3", "completed");
      yield* minutes(1);
      expect(sent).toHaveLength(reminders);
      expect((yield* open).alerts.map(({ title }) => title)).toEqual(alerts);
    }).pipe(Effect.scoped),
);

it.effect("what the user writes in a chat of its own is answered as one chain in one row", () =>
  Effect.gen(function* () {
    const { run, asks, writes, open, state, judge, sent } = yield* serve();
    judge.says = { answered: [1], more: [], title: "Plant the beans in May" };
    yield* run("r1", "running");
    yield* asks("When do I plant beans?", "r1");
    expect(yield* open).toMatchObject({ rows: [], alerts: [] });
    yield* writes("In May, after the last frost.", "r1");
    yield* run("r1", "completed");
    expect(judge.asked[0]).toContain('The user wrote: "When do I plant beans?"');
    expect(yield* open).toMatchObject({
      rows: [
        {
          says: "Plant the beans in May",
          answer: {
            itemId: "said-In May, after the last frost.",
            replyId: "asked-When do I plant beans?",
          },
        },
      ],
      alerts: [{ title: "Plant the beans in May", urgency: "news" }],
    });
    judge.says = { answered: [1], more: [], title: "Peas go in earlier, in March" };
    yield* run("r2", "running");
    yield* asks("And peas?", "r2");
    expect((yield* open).rows).toEqual([]);
    yield* writes("Those in March.", "r2");
    yield* run("r2", "completed");
    expect((yield* open).rows).toMatchObject([
      { says: "Peas go in earlier, in March", answer: { replyId: "asked-And peas?" } },
    ]);
    expect((yield* state).entries).toHaveLength(1);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect.each([
  // Both had their answer, so both come back.
  { second: "completed", rows: ["In May.", "In March."], judged: { answered: [1] } },
  // They took the second one out of the queue again, which says nothing about the first.
  { second: "cancelled", rows: ["In March."], judged: { answered: [1] } },
  // The first is only answered with the second, and that is one notification. As no model took it
  // for an answer, a later one can still come.
  { second: "completed", rows: ["In May."], judged: { answered: [] } },
  // No model can tell, so each has what its own turn ended on.
  { second: "completed", rows: ["In May.", "In March."], judged: null },
])("two messages in a row are answered on their own: %j", ({ second, rows, judged }) =>
  Effect.gen(function* () {
    const { run, asks, writes, open, state, judge, minutes, takeBack } = yield* serve();
    judge.says = judged && { ...judged, more: [] };
    yield* run("r1", "running");
    yield* asks("When do I plant peas?", "r1");
    yield* run("r2", "queued", { startedAt: null });
    yield* asks("And beans?", "r2", { status: "pending" });
    yield* writes("In March.", "r1");
    yield* run("r1", "completed");
    const first = judged?.answered.length === 1 ? ["In March."] : [];
    expect((yield* open).rows.map(({ says }) => says)).toEqual(first);
    if (second === "completed") {
      yield* run("r2", "running");
      yield* asks("And beans?", "r2");
      yield* writes("In May.", "r2");
    } else {
      yield* takeBack("asked-And beans?");
    }
    yield* run("r2", second);
    yield* minutes(3);
    expect((yield* open).rows.map(({ says }) => says).toSorted()).toEqual(rows.toSorted());
    expect((yield* state).entries.filter(({ owed }) => owed !== undefined)).toHaveLength(
      judged?.answered.length === 0 ? 1 : 0,
    );
  }).pipe(Effect.scoped),
);

it.effect("a Stop takes nothing from what was answered before it, also without a model", () =>
  Effect.gen(function* () {
    const { run, asks, writes, open, judge, item } = yield* serve();
    judge.says = null;
    yield* run("r1", "running");
    yield* asks("When do I plant peas?", "r1");
    yield* run("r2", "queued", { startedAt: null });
    yield* asks("And beans?", "r2", { status: "pending" });
    yield* writes("In March.", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* asks("And beans?", "r2");
    yield* item("stop", { type: "run_interrupt_request", runId: "r2" });
    yield* run("r2", "interrupted");
    expect((yield* open).rows).toMatchObject([
      { says: "In March.", answer: { replyId: "asked-When do I plant peas?" } },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("what the agent said on its way never becomes the answer after it sent something", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, writes, open, judge, minutes, sent } = yield* serve();
    yield* run("r1", "running");
    yield* notify("The gate is painted", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-The gate is painted", "r2", "Which red?");
    judge.says = { answered: [], more: [] };
    yield* writes("Checking the shed log.", "r2");
    yield* says("Still looking.", "r2");
    yield* run("r2", "completed");
    yield* minutes(1);
    expect((yield* open).rows).toEqual([]);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("judges what it sends once, however many turns the work takes", () =>
  Effect.gen(function* () {
    const { run, asks, says, judge, shell, open } = yield* serve();
    shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
    judge.says = { answered: [], more: [] };
    yield* run("r1", "running");
    yield* asks("Tell me when the paint is dry", "r1");
    for (let turn = 1; turn <= 70; turn += 1) {
      yield* run(`r${turn}`, "running");
      yield* says(`Still wet, look ${turn}.`, `r${turn}`);
      yield* run(`r${turn}`, "completed");
    }
    expect(judge.asked).toHaveLength(70);
    judge.says = { answered: [1], more: [], title: "The paint is dry" };
    yield* run("r71", "running");
    yield* says("It is dry.", "r71");
    yield* run("r71", "completed");
    expect((yield* open).rows).toMatchObject([{ says: "The paint is dry" }]);
  }).pipe(Effect.scoped),
);

it.effect("an answer comes at the end of its turn, whatever still goes on in the background", () =>
  Effect.gen(function* () {
    const { run, asks, writes, says, open, judge, shell } = yield* serve();
    yield* run("r1", "running");
    yield* asks("Run the tests", "r1");
    yield* asks("And when do I plant peas?", "r1");
    shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
    judge.says = { answered: [1], more: [] };
    yield* writes("Peas in March. The tests still run.", "r1");
    yield* run("r1", "completed");
    expect((yield* open).rows).toMatchObject([
      { answer: { replyId: "asked-And when do I plant peas?" } },
    ]);
    shell.pendingBackgroundTasks = [];
    yield* run("r2", "running");
    yield* says("The tests pass.", "r2");
    yield* run("r2", "completed");
    expect((yield* open).rows).toMatchObject([
      { says: "The tests pass.", answer: { replyId: "asked-Run the tests" } },
      { says: "Peas in March. The tests still run." },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("a result from elsewhere still comes back as the reply to what they asked for", () =>
  Effect.gen(function* () {
    const { run, asks, says, open, state, sent, minutes, judge, item } = yield* serve({
      isCaptain: true,
    });
    yield* run("r1", "running");
    yield* asks("Tell me on Friday if it rained", "r1");
    judge.says = { answered: [], more: [] };
    yield* says("I will.", "r1");
    yield* item("scheduled", {
      type: "dynamic_tool",
      toolName: "mcp__t3-code__schedule_task",
      runId: "r1",
      input: {},
      output: {},
    });
    yield* run("r1", "completed");
    yield* minutes(5);
    expect(sent).toEqual([]);
    judge.says = { answered: [1], more: [], title: "It rained on Friday" };
    yield* run("r2", "running");
    yield* says("It did rain.", "r2");
    yield* run("r2", "completed");
    expect((yield* open).rows).toMatchObject([{ says: "It rained on Friday" }]);
    // One that never comes is not waited for longer than this.
    judge.says = { answered: [], more: [] };
    yield* run("r3", "running");
    yield* asks("And on Saturday", "r3");
    yield* item("scheduled again", {
      type: "dynamic_tool",
      toolName: "mcp__t3-code__schedule_task",
      runId: "r3",
      input: {},
      output: {},
    });
    yield* run("r3", "completed");
    yield* minutes(5);
    expect((yield* state).entries).toHaveLength(2);
    yield* TestClock.adjust("4 days");
    yield* minutes(1);
    expect((yield* state).entries).toHaveLength(1);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a follow-up to an answer that was read holds up nothing once it is taken back", () =>
  Effect.gen(function* () {
    const { run, asks, writes, settle, state, waiting, takeBack } = yield* serve();
    yield* run("r1", "running");
    yield* asks("When do I plant peas?", "r1");
    yield* writes("In March.", "r1");
    yield* run("r1", "completed");
    yield* settle("w1");
    yield* asks("And beans?", "r2", { status: "pending" });
    expect(yield* waiting).toMatchObject([{ itemId: "asked-And beans?", runId: "r2" }]);
    yield* takeBack("asked-And beans?");
    expect(yield* waiting).toEqual([]);
    expect((yield* state).entries).toMatchObject([{ id: "w1", settledAt: expect.any(String) }]);
    expect((yield* state).entries[0]).not.toHaveProperty("owed");
  }).pipe(Effect.scoped),
);

it.effect("a question of the agent stays open while the user writes about something else", () =>
  Effect.gen(function* () {
    const { run, notify, asks, writes, open } = yield* serve();
    yield* run("r1", "running");
    yield* notify("Paint it red?", "r1", { waits: true });
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* asks("When do I plant beans?", "r2");
    yield* writes("In May.", "r2");
    yield* run("r2", "completed");
    expect((yield* open).rows).toMatchObject([{ says: "In May." }, { says: "Paint it red?" }]);
  }).pipe(Effect.scoped),
);

it.effect.each([{ isCaptain: true }, { isCaptain: false }])(
  "results come beside an open question, each with its row and alert: %j",
  ({ isCaptain }) =>
    Effect.gen(function* () {
      const { run, notify, open, state } = yield* serve({ isCaptain });
      yield* run("r1", "running");
      yield* notify("Paint it red?", "r1", { waits: true });
      yield* run("r1", "completed");
      yield* run("r2", "running");
      yield* notify("The gate is fixed", "r2");
      yield* notify("The lawn is mown", "r2");
      yield* run("r2", "completed");
      const { rows, alerts } = yield* open;
      expect(rows.map(({ says }) => says)).toEqual([
        "The lawn is mown",
        "The gate is fixed",
        "Paint it red?",
      ]);
      expect(alerts).toMatchObject([
        { title: "Paint it red?", urgency: "blocking" },
        { title: "The gate is fixed", urgency: "news" },
        { title: "The lawn is mown", urgency: "news" },
      ]);
      // The chat waits at its question, and the computer still hears of the latest result.
      const now = DateTime.formatIso(yield* DateTime.now);
      expect([...latestNotifications(yield* state, now).values()]).toMatchObject([
        { title: "Paint it red?", waits: true, news: { title: "The lawn is mown" } },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("the rest of an answer leaves the question it came with open", () =>
  Effect.gen(function* () {
    const { run, notify, reply, says, open, judge, sent, minutes } = yield* serve({
      isCaptain: true,
    });
    yield* run("r1", "running");
    yield* notify("The trip is booked", "r1");
    yield* run("r2", "running");
    yield* reply("sent-The trip is booked", "r2", "What does it cost?");
    judge.says = { answered: [1], more: [1], title: "Window or aisle?" };
    yield* says("Do you want a window seat? I look up the price.", "r2");
    judge.says = { answered: [1], more: [], title: "It costs 300 dollars" };
    yield* says("300 dollars.", "r2");
    yield* notify("The hotel is booked", "r2");
    yield* run("r2", "completed");
    yield* minutes(5);
    const { rows, alerts } = yield* open;
    const answer = { replyId: "reply-What does it cost?" };
    expect(rows).toMatchObject([
      { says: "The hotel is booked" },
      { says: "It costs 300 dollars", answer },
      { says: "Window or aisle?", answer },
    ]);
    expect(alerts.map(({ urgency }) => urgency).toSorted()).toEqual(["blocking", "news", "news"]);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a captain answers each thing they wrote as a reply, and its result as the same", () =>
  Effect.gen(function* () {
    const { run, asks, says, notify, open, state, judge, subagents, sent, minutes } = yield* serve({
      isCaptain: true,
    });
    yield* run("r1", "running");
    yield* asks("Paint the gate", "r1");
    judge.says = { answered: [], more: [] };
    yield* says("Got it.", "r1");
    const task = { id: "t1", runId: "r1", childThreadId: "worker", completionWake: "always" };
    subagents.set("t1", { ...task, status: "running", startedAt: null });
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* asks("When do I plant beans?", "r2");
    judge.says = { answered: [1], more: [], title: "Plant the beans in May" };
    yield* says("In May.", "r2");
    yield* run("r2", "completed");
    expect((yield* open).rows).toMatchObject([
      { says: "Plant the beans in May", answer: { replyId: "asked-When do I plant beans?" } },
    ]);
    subagents.set("t1", { ...task, status: "completed", startedAt: null });
    yield* run("r3", "running");
    yield* notify("The gate is painted", "r3");
    yield* run("r3", "completed");
    // Its own mention is the answer, under what they wrote, and nothing else stands for that.
    expect((yield* open).rows).toMatchObject([
      { says: "The gate is painted", answer: { replyId: "asked-Paint the gate" } },
      { says: "Plant the beans in May" },
    ]);
    expect((yield* state).entries).toHaveLength(2);
    yield* minutes(5);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("what gets no answer in its own chat leaves no trace, and what was read no row", () =>
  Effect.gen(function* () {
    const { run, asks, writes, open, state, sent, minutes, mark } = yield* serve();
    yield* run("r1", "running");
    yield* asks("When do I plant beans?", "r1");
    yield* run("r1", "failed");
    yield* minutes(3);
    expect(yield* state).toMatchObject({ entries: [] });
    expect(sent).toEqual([]);
    yield* run("r2", "running");
    yield* asks("And peas?", "r2");
    yield* writes("In March.", "r2");
    yield* mark("message-said-In March.");
    yield* run("r2", "completed");
    expect(yield* open).toMatchObject({ rows: [], alerts: [] });
  }).pipe(Effect.scoped),
);

it.effect.each([{ isSent: true }, { isSent: false }])(
  "work that outlasts their turn brings its result to them exactly once: %j",
  ({ isSent }) =>
    Effect.gen(function* () {
      const { run, asks, writes, says, item, shell, judge, sent, minutes, told, open } =
        yield* serve();
      judge.only = "tests pass";
      yield* run("r1", "running");
      yield* asks("Run the tests and tell me", "r1");
      yield* writes("A helper runs them. You hear from me.", "r1");
      shell.pendingBackgroundTasks = [{ kind: "subagent", runId: "r1" }];
      yield* run("r1", "completed");
      yield* minutes(5);
      expect(yield* told).toEqual([]);
      expect(sent).toEqual([]);

      // The helper is done, which begins the next turn.
      shell.pendingBackgroundTasks = [];
      yield* run("r2", "running");
      yield* item("helper is done", { type: "notification", runId: "r2" });
      if (isSent) yield* says("All tests pass.", "r2");
      yield* writes("The helper says that they pass.", "r2");
      yield* run("r2", "completed");
      yield* minutes(1);
      if (!isSent) {
        // It did not send it, so it is asked to.
        expect(yield* told).toEqual([]);
        expect(sent).toMatchObject([{ threadId, text: expect.stringContaining("tell me") }]);
        yield* run("r3", "running", { userMessageId: sent[0]!.messageId });
        yield* writes("All tests pass.", "r3");
        yield* run("r3", "completed");
      }
      // Nothing that comes later is a second answer.
      yield* run("r4", "running");
      yield* item("a schedule", { type: "notification", runId: "r4" });
      yield* writes("The nightly tests pass too.", "r4");
      yield* run("r4", "completed");
      yield* minutes(5);
      expect(yield* told).toEqual(["said-All tests pass."]);
      expect((yield* open).alerts).toHaveLength(1);
      expect(sent).toHaveLength(isSent ? 0 : 1);
    }).pipe(Effect.scoped),
);

it.effect("one 'Yes' never makes an answer of every turn that follows", () =>
  Effect.gen(function* () {
    const { run, notify, reply, writes, agentWrites, shell, judge, sent, minutes, told } =
      yield* serve();
    yield* run("r1", "running");
    yield* notify("Delete the old pictures?", "r1", { waits: true });
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-Delete the old pictures?", "r2", "Yes");
    shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
    judge.says = { answered: [1], more: [1] };
    yield* writes("It has begun and takes the night.", "r2");
    yield* run("r2", "completed");
    for (let turn = 3; turn < 30; turn += 1) {
      yield* run(`r${turn}`, "running");
      yield* agentWrites(`News ${turn}`, `r${turn}`);
      yield* writes(`So many are gone: ${turn}.`, `r${turn}`);
      yield* run(`r${turn}`, "completed");
      yield* minutes(1);
    }
    const first = ["sent-Delete the old pictures?", "said-It has begun and takes the night."];
    expect(yield* told).toEqual(first);
    expect(sent).toEqual([]);
    // Once all of it is over, it is asked for how it ended, and only once.
    shell.pendingBackgroundTasks = [];
    yield* run("r30", "running");
    yield* agentWrites("The last one is gone", "r30");
    yield* run("r30", "completed");
    yield* minutes(1);
    expect(sent).toHaveLength(1);
    yield* run("r31", "running", { userMessageId: sent[0]!.messageId });
    judge.says = { answered: [1], more: [] };
    yield* writes("All old pictures are gone.", "r31");
    yield* run("r31", "completed");
    yield* minutes(5);
    expect(yield* told).toEqual([...first, "said-All old pictures are gone."]);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("a worker's report goes to its caller and never to the user who looked in on it", () =>
  Effect.gen(function* () {
    const { run, notify, reply, asks, says, writes, agentWrites, judge, sent, minutes, ...chat } =
      yield* serve({ isWorker: true });
    judge.says = { answered: [], more: [] };
    yield* run("r1", "running");
    yield* agentWrites("Cancel the old plan", "r1");
    yield* notify("Sign in to the shop", "r1", { waits: true });
    yield* writes("I wait for the sign-in.", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* reply("sent-Sign in to the shop", "r2", "Yeah");
    yield* notify("Now the code", "r2", { waits: true });
    yield* asks("482 913", "r2", { inputIntent: "steer" });
    yield* asks("Why can't you do that yourself?", "r2", { inputIntent: "steer" });
    yield* says("Looking into it.", "r2");
    // A restart cuts the turn short, and it goes on in the next run.
    yield* run("r2", "cancelled");
    yield* run("r3", "running", { restartContinuationOfRunId: "r2" });
    yield* agentWrites("Go on with the second plan", "r3");
    yield* writes("The first plan is cancelled.", "r3");
    yield* run("r3", "completed");
    yield* run("r4", "running");
    yield* agentWrites("And the third", "r4");
    yield* writes("Ready to send: all plans are cancelled.", "r4");
    yield* run("r4", "completed");
    yield* minutes(5);
    expect(yield* chat.told).toEqual(["sent-Sign in to the shop", "sent-Now the code"]);
    // Its caller hears what they still wait for, once, and nothing of what they only gave.
    expect(sent).toMatchObject([{ threadId: callerId, createdBy: "agent" }]);
    expect(sent[0]!.text).toContain("Why can't you do that yourself?");
    expect(sent[0]!.text).not.toContain("Yeah");
    expect(sent[0]!.text).not.toContain("482");
    expect((yield* chat.state).entries.some(({ owed }) => owed !== undefined)).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("a question into a worker's turn has one answer, and the report after it is none", () =>
  Effect.gen(function* () {
    const { run, asks, writes, agentWrites, judge, sent, minutes, told } = yield* serve({
      isWorker: true,
    });
    judge.only = "red";
    yield* run("r1", "running");
    yield* agentWrites("Paint the gate", "r1");
    yield* asks("Which colour?", "r1", { inputIntent: "steer" });
    yield* writes("Signal red, as on the fence.", "r1");
    yield* writes("The gate is painted red. Please tell the user.", "r1");
    yield* run("r1", "completed");
    yield* minutes(3);
    expect(yield* told).toEqual(["said-Signal red, as on the fence."]);
    expect(sent).toEqual([]);

    // Only the report says it, so its caller knows that they wait for it.
    yield* run("r2", "running");
    yield* agentWrites("Paint the door", "r2");
    yield* asks("The same one?", "r2", { inputIntent: "steer" });
    yield* writes("The door is painted red too.", "r2");
    yield* run("r2", "completed");
    yield* minutes(3);
    expect(yield* told).toHaveLength(1);
    expect(sent).toMatchObject([{ threadId: callerId }]);
  }).pipe(Effect.scoped),
);

it.effect("a turn that the user began with a worker ends on their answer", () =>
  Effect.gen(function* () {
    const { run, asks, writes, agentWrites, sent, minutes, told } = yield* serve({
      isWorker: true,
    });
    yield* run("r1", "running");
    yield* agentWrites("Paint the gate", "r1");
    yield* writes("Painted.", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* asks("Which red?", "r2");
    yield* writes("Signal red.", "r2");
    yield* run("r2", "completed");
    expect(yield* told).toEqual(["said-Signal red."]);
    // With word of an agent in between, the end can be for that one.
    yield* run("r3", "running");
    yield* asks("Two coats?", "r3");
    yield* agentWrites("Paint the door too", "r3");
    yield* writes("Both are painted twice.", "r3");
    yield* run("r3", "completed");
    yield* minutes(3);
    expect(yield* told).toHaveLength(1);
    expect(sent).toMatchObject([{ threadId: callerId }]);
  }).pipe(Effect.scoped),
);

it.effect("what a worker sends them in a later turn is the answer they asked for, once", () =>
  Effect.gen(function* () {
    const { run, asks, writes, says, agentWrites, shell, judge, sent, minutes, told } =
      yield* serve({ isWorker: true });
    judge.only = "dry";
    yield* run("r1", "running");
    yield* asks("Tell me when it is dry", "r1");
    yield* writes("You hear from me.", "r1");
    shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* agentWrites("Is the paint dry?", "r2");
    yield* says("It is dry now.", "r2");
    yield* writes("Report: the gate is dry, and they have that.", "r2");
    shell.pendingBackgroundTasks = [];
    yield* run("r2", "completed");
    yield* minutes(5);
    expect(yield* told).toEqual(["said-It is dry now."]);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a worker whose caller is gone is asked for the answer itself", () =>
  Effect.gen(function* () {
    const { run, asks, writes, agentWrites, caller, sent, minutes, told, judge } = yield* serve({
      isWorker: true,
    });
    caller.archivedAt = DateTime.makeUnsafe(START);
    judge.says = { answered: [], more: [] };
    yield* run("r1", "running");
    yield* agentWrites("Paint the gate", "r1");
    yield* asks("Which red?", "r1", { inputIntent: "steer" });
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* agentWrites("Go on", "r2");
    yield* writes("All is painted.", "r2");
    yield* run("r2", "completed");
    yield* minutes(1);
    expect(sent).toMatchObject([{ threadId, text: expect.stringContaining("Which red?") }]);
    yield* run("r3", "running", { userMessageId: sent[0]!.messageId });
    yield* writes("Signal red.", "r3");
    yield* run("r3", "completed");
    yield* minutes(3);
    expect(yield* told).toEqual(["said-Signal red."]);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("a worker's report stays with its caller, however they wrote in that turn", () =>
  Effect.gen(function* () {
    const { run, asks, writes, agentWrites, follow, sent, told, minutes } = yield* serve({
      isWorker: true,
    });
    yield* run("r1", "running");
    yield* asks("Which red?", "r1");
    yield* agentWrites("Paint the door too", "r1");
    yield* asks("And how many coats?", "r1", { inputIntent: "steer" });
    const report = yield* writes("Report: two coats of signal red.", "r1");
    // Nobody knows yet that the turn ends on it.
    const following = yield* Effect.forkChild(follow(report));
    yield* Effect.raceFirst(
      Fiber.join(following),
      TestClock.adjust("5 seconds").pipe(
        Effect.andThen(TestClock.withLive(Effect.sleep("5 millis"))),
        Effect.forever,
      ),
    );
    expect(yield* told).toEqual([]);
    yield* run("r1", "failed");
    yield* minutes(3);
    expect(yield* told).toEqual([]);
    // One message says both things they wait for.
    expect(sent).toMatchObject([{ threadId: callerId }]);
    expect(sent[0]!.text).toContain('"Which red?" and "And how many coats?"');
  }).pipe(Effect.scoped),
);

it.effect("all that waits for an answer is asked for in one message, also after a failure", () =>
  Effect.gen(function* () {
    const { run, asks, writes, item, shell, judge, line, sent, told, minutes } = yield* serve();
    judge.only = "both";
    yield* run("r1", "running");
    yield* asks("Paint the gate and tell me", "r1");
    yield* writes("Begun.", "r1");
    shell.pendingBackgroundTasks = [{ kind: "subagent", runId: "r1" }];
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* asks("Paint the door and tell me", "r2");
    yield* writes("Begun too.", "r2");
    yield* run("r2", "completed");
    shell.pendingBackgroundTasks = [];
    yield* run("r3", "running");
    yield* item("helpers are done", { type: "notification", runId: "r3" });
    yield* writes("Painted.", "r3");
    yield* run("r3", "completed");
    line.isCut = true;
    yield* minutes(5);
    expect(sent).toEqual([]);
    line.isCut = false;
    yield* minutes(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("the gate");
    expect(sent[0]!.text).toContain("the door");
    yield* run("r4", "running", { userMessageId: sent[0]!.messageId });
    judge.says = { answered: [1, 2], more: [] };
    yield* writes("The gate and the door are both painted.", "r4");
    yield* run("r4", "completed");
    yield* minutes(5);
    expect(yield* told).toEqual(["said-The gate and the door are both painted."]);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect.each([{ isLimited: false }, { isLimited: true }])(
  "work that goes on in silence leaves what they asked for open: %j",
  ({ isLimited }) =>
    Effect.gen(function* () {
      const { run, asks, writes, says, item, shell, judge, sent, told, minutes } = yield* serve();
      judge.only = "tests pass";
      yield* run("r1", "running");
      yield* asks("Run the tests and tell me", "r1");
      yield* writes("A helper runs them.", "r1");
      shell.pendingBackgroundTasks = [{ kind: "subagent", runId: "r1" }];
      yield* run("r1", "completed");
      shell.pendingBackgroundTasks = [];
      yield* run("r2", "running");
      yield* item("helper is done", { type: "notification", runId: "r2" });
      if (isLimited) Object.assign(shell, { lastErrorClass: "usage_limit" });
      yield* run("r2", isLimited ? "failed" : "completed");
      yield* minutes(3);
      expect(sent).toHaveLength(isLimited ? 0 : 1);
      yield* run("r3", "running", isLimited ? {} : { userMessageId: sent[0]!.messageId });
      yield* run("r3", "completed");
      yield* minutes(3);
      expect(sent).toHaveLength(1);
      // Asked once is enough, and its answer still finds them.
      yield* run("r4", "running");
      yield* item("a schedule", { type: "notification", runId: "r4" });
      yield* says("The tests pass.", "r4");
      yield* run("r4", "completed");
      expect(yield* told).toEqual(["said-The tests pass."]);
    }).pipe(Effect.scoped),
);

it.effect.each([{ isWorker: true }, { isWorker: false }])(
  "without a model, 'on it' is not taken for the result that came later: %j",
  ({ isWorker }) =>
    Effect.gen(function* () {
      const { run, asks, writes, agentWrites, shell, judge, sent, told, minutes } = yield* serve({
        isWorker,
      });
      judge.says = null;
      yield* run("r1", "running");
      yield* asks("Paint the gate and tell me", "r1");
      yield* writes("On it.", "r1");
      shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
      yield* run("r1", "completed");
      shell.pendingBackgroundTasks = [];
      yield* run("r2", "running");
      yield* agentWrites("How far are you?", "r2");
      yield* writes("The gate is painted.", "r2");
      yield* run("r2", "completed");
      yield* minutes(3);
      expect(yield* told).toEqual([]);
      expect(sent).toMatchObject([{ threadId: isWorker ? callerId : threadId }]);
      if (isWorker) return;
      yield* run("r3", "running", { userMessageId: sent[0]!.messageId });
      yield* writes("It is painted.", "r3");
      yield* run("r3", "completed");
      yield* minutes(3);
      expect(yield* told).toEqual(["said-It is painted."]);
      expect(sent).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect.each([{ isSent: true }, { isSent: false }])(
  "what nothing here was at work on still reaches them when it comes: %j",
  ({ isSent }) =>
    Effect.gen(function* () {
      const { run, asks, writes, says, agentWrites, judge, sent, told, minutes } = yield* serve();
      judge.only = "9164";
      yield* run("r1", "running");
      yield* asks("The build agent writes a number here. Tell me which", "r1");
      yield* writes("Nothing has come yet.", "r1");
      yield* run("r1", "completed");
      yield* minutes(5);
      const first = ["said-Nothing has come yet."];
      expect(yield* told).toEqual(first);
      yield* run("r2", "running");
      yield* agentWrites("The number is in", "r2");
      if (isSent) yield* says("It is 9164.", "r2");
      else yield* writes("Number 9164 came in.", "r2");
      yield* run("r2", "completed");
      yield* minutes(2);
      expect(sent).toHaveLength(isSent ? 0 : 1);
      if (!isSent) {
        yield* run("r3", "running", { userMessageId: sent[0]!.messageId });
        yield* writes("It is 9164.", "r3");
        yield* run("r3", "completed");
      }
      yield* run("r4", "running");
      yield* agentWrites("And thanks", "r4");
      yield* writes("All is done, 9164 is used.", "r4");
      yield* run("r4", "completed");
      yield* minutes(5);
      expect(yield* told).toEqual([...first, "said-It is 9164."]);
      expect(sent).toHaveLength(isSent ? 0 : 1);
    }).pipe(Effect.scoped),
);

it.effect("once they go on with something else, an earlier word is left as it was", () =>
  Effect.gen(function* () {
    const { run, asks, writes, agentWrites, judge, sent, told, minutes } = yield* serve();
    judge.only = "In March";
    yield* run("r1", "running");
    yield* asks("Plan the garden", "r1");
    yield* writes("Which part?", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* asks("When do I plant peas?", "r2");
    yield* writes("In March.", "r2");
    yield* run("r2", "completed");
    yield* run("r3", "running");
    yield* agentWrites("News of the fence", "r3");
    yield* writes("Noted.", "r3");
    yield* run("r3", "completed");
    yield* minutes(5);
    expect(yield* told).toEqual(["said-Which part?", "said-In March."]);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect.each([{ isLimited: false }, { isLimited: true }])(
  "the rest of an answer is not lost when the work goes on in silence: %j",
  ({ isLimited }) =>
    Effect.gen(function* () {
      const { run, asks, writes, says, item, shell, judge, sent, told, minutes } = yield* serve();
      yield* run("r1", "running");
      yield* asks("How many tests passed?", "r1");
      judge.says = { answered: [1], more: [1] };
      yield* writes("All unit tests. The total comes later.", "r1");
      shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
      yield* run("r1", "completed");
      shell.pendingBackgroundTasks = [];
      yield* run("r2", "running");
      yield* item("command is done", { type: "notification", runId: "r2" });
      if (isLimited) Object.assign(shell, { lastErrorClass: "usage_limit" });
      yield* run("r2", isLimited ? "failed" : "completed");
      yield* minutes(5);
      expect(sent).toHaveLength(isLimited ? 0 : 1);
      judge.says = { answered: [1], more: [] };
      yield* run("r3", "running");
      yield* says("All 80 passed.", "r3");
      yield* run("r3", "completed");
      yield* minutes(5);
      expect(yield* told).toEqual([
        "said-All unit tests. The total comes later.",
        "said-All 80 passed.",
      ]);
      expect(sent).toHaveLength(isLimited ? 0 : 1);
    }).pipe(Effect.scoped),
);

it.effect("an answer to one of two things they wrote at once leaves the other open", () =>
  Effect.gen(function* () {
    const { run, asks, writes, says, agentWrites, judge, sent, told, minutes } = yield* serve();
    yield* run("r1", "running");
    yield* asks("When do I plant peas?", "r1");
    yield* asks("And tell me the build number", "r1", { inputIntent: "steer" });
    // The one they wrote last comes first.
    judge.says = { answered: [2], more: [] };
    yield* writes("In March. The number has not come yet.", "r1");
    yield* run("r1", "completed");
    yield* minutes(5);
    const first = ["said-In March. The number has not come yet."];
    expect(yield* told).toEqual(first);
    judge.says = { answered: [1], more: [] };
    yield* run("r2", "running");
    yield* agentWrites("The number is in", "r2");
    yield* says("It is 9164.", "r2");
    yield* run("r2", "completed");
    yield* minutes(5);
    expect(yield* told).toEqual([...first, "said-It is 9164."]);
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("one failure long after the turn does not use up the time to ask again", () =>
  Effect.gen(function* () {
    const { run, asks, writes, item, judge, line, sent, minutes } = yield* serve();
    judge.says = { answered: [], more: [] };
    yield* run("r1", "running");
    yield* asks("Tell me how it ends", "r1");
    yield* run("r1", "completed");
    yield* run("r2", "running");
    yield* item("helper is done", { type: "notification", runId: "r2" });
    yield* writes("It ended well.", "r2");
    yield* run("r2", "completed");
    yield* TestClock.adjust("90 minutes");
    line.isCut = true;
    yield* minutes(1);
    line.isCut = false;
    yield* minutes(2);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.scoped),
);
