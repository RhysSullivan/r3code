import {
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  type CaptainRun,
  advanceCaptainMessageThreads,
  captainMessageThreads,
  captainMessageThreadsAmong,
  captainMessageThreadStatusText,
  captainMessageThreadView,
  captainSentElsewhereIn,
  captainThreadEnterDelay,
  createCaptainMessageThreadAtoms,
} from "./captainMessageThreads.ts";
import type { EnvironmentThreadOutline, EnvironmentThreadShell } from "./models.ts";
import { v2Now, v2Projection, v2ThreadId, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { scopeThreadShell } from "./shell.ts";
import type { EnvironmentThreadStatus } from "./threadState.ts";

const environmentId = EnvironmentId.make("environment-v2");
const captain = { promotedAt: DateTime.formatIso(v2Now) };
const startMs = DateTime.toEpochMillis(v2Now);

/** Rows in the order they were recorded, a second apart, all in the run the last `run` named. */
function chat() {
  const rows: OrchestrationV2ProjectedTurnItem[] = [];
  let runId = RunId.make("run-1");
  const push = (
    id: string,
    item: object,
    at = rows.length + 1,
    status: OrchestrationV2TurnItem["status"] = "completed",
  ) => {
    const time = DateTime.makeUnsafe(startMs + at * 1000);
    rows.push({
      position: rows.length,
      visibility: "local",
      sourceThreadId: v2ThreadId,
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        threadId: v2ThreadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: rows.length,
        status,
        title: null,
        startedAt: time,
        completedAt: time,
        updatedAt: time,
        ...item,
      } as OrchestrationV2TurnItem,
    });
    return api;
  };
  const tool = (
    id: string,
    toolName: string,
    output: unknown,
    options?: { at?: number; status?: OrchestrationV2TurnItem["status"]; input?: object },
  ) =>
    push(
      id,
      {
        type: "dynamic_tool",
        toolName: `mcp__t3-code__${toolName}`,
        input: options?.input ?? {},
        output,
      },
      options?.at,
      options?.status,
    );
  const api = {
    rows,
    run: (id: string) => {
      runId = RunId.make(id);
      return api;
    },
    user: (id: string) =>
      push(id, {
        type: "user_message",
        messageId: MessageId.make(id),
        createdBy: "user",
        text: id,
        attachments: [],
      }),
    /** Another agent writes to the captain. */
    asks: (id: string) =>
      push(id, {
        type: "user_message",
        messageId: MessageId.make(id),
        createdBy: "agent",
        creationSource: "mcp",
        text: id,
        attachments: [],
      }),
    /** The captain's own text, which only its chat shows. */
    notes: (id: string) =>
      push(id, {
        type: "assistant_message",
        messageId: MessageId.make(id),
        text: id,
        streaming: false,
      }),
    wake: (id: string) => push(id, { type: "notification", source: null, summary: id }),
    says: (id: string, status: OrchestrationV2TurnItem["status"] = "completed") =>
      tool(id, "message_user", status === "completed" ? { sentMessage: id } : undefined, {
        status,
      }),
    /** Ends the running call `id`. */
    returns: (id: string, output: object, status: "completed" | "failed" = "completed") => {
      const index = rows.findIndex(({ item }) => item.id === id);
      const row = rows[index]!;
      rows[index] = { ...row, item: { ...row.item, status, output } as OrchestrationV2TurnItem };
      return api;
    },
    delegate: (task: string, status: "completed" | "running" = "completed") =>
      tool(`call-${task}`, "delegate_task", status === "running" ? undefined : { taskId: task }, {
        status,
      }),
    /** The record of a thread the captain put to work, written as it starts. */
    spawned: (
      thread: string,
      options?: { task?: string; at?: number; status?: OrchestrationV2TurnItem["status"] },
    ) =>
      push(
        `record-${options?.task ?? thread}`,
        {
          type: "subagent",
          subagentId: NodeId.make(options?.task ?? thread),
          origin: "app_owned",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          childThreadId: ThreadId.make(thread),
          title: `Title of ${thread}`,
          prompt: "",
          result: null,
        },
        options?.at,
        options?.status ?? "running",
      ),
    sends: (id: string, thread: string, output?: object) =>
      tool(id, "t3_thread_send", {
        threadId: thread,
        link: `[Title of ${thread}](t3-thread://v2/${environmentId}/${thread})`,
        ...output,
      }),
    tool,
  };
  return api;
}

/** A run by when it was requested and when it completed, in seconds; without an end it still works. */
const runOf = (id: string, from: number, to?: number, more?: Partial<CaptainRun>): CaptainRun => ({
  id: RunId.make(id),
  userMessageId: MessageId.make(`message-of-${id}`),
  status: to === undefined ? "running" : "completed",
  requestedAt: DateTime.makeUnsafe(startMs + from * 1000),
  completedAt: to === undefined ? null : DateTime.makeUnsafe(startMs + to * 1000),
  ...more,
});
/** The run in which T3 asks the captain again for what `about` left unsaid. */
const reminderOf = (about: string, id: string, from: number, to?: number): CaptainRun =>
  runOf(id, from, to, { userMessageId: MessageId.make(`message:captain-unanswered:${about}`) });
type Runs = ReadonlyArray<CaptainRun>;
const working = (id: string): Runs => [runOf(id, 0)];

/** Without `runs`, all of them ended long ago. */
const groupsOf = ({ rows }: ReturnType<typeof chat>, runs: Runs = [], at = 1000) =>
  captainMessageThreads(rows, captain, environmentId, runs, startMs + at * 1000, true);
const threadsUnder = (source: ReturnType<typeof chat>, runs?: Runs, at?: number) =>
  Object.fromEntries(
    [...groupsOf(source, runs, at)].map(([anchor, { threads }]) => [
      anchor,
      threads.map(({ ref }) => ref.threadId as string),
    ]),
  );

describe("which message a thread goes under", () => {
  it("is the nearest one the captain sent before starting it, in the order they started", () => {
    expect(
      threadsUnder(
        chat()
          .user("ask")
          .says("first")
          .delegate("a")
          .spawned("a")
          .delegate("b")
          .spawned("b")
          .says("second")
          .delegate("c")
          .spawned("c")
          .run("run-2")
          .user("again")
          .says("third")
          .spawned("d"),
      ),
    ).toEqual({ first: ["a", "b"], second: ["c"], third: ["d"] });
  });

  it("follows the call when the thread is recorded after the next message", () => {
    const source = chat()
      .user("ask")
      .says("first")
      .delegate("a")
      .delegate("b", "running")
      .says("second")
      .spawned("a")
      .spawned("b");
    expect(threadsUnder(source, working("run-1"))).toEqual({ first: ["a", "b"] });
  });

  it.each([
    ["t3_thread_launch", { threadId: "a" }],
    ["create_threads", { threads: [{ threadId: "a" }] }],
  ])("follows a %s call that is still out when the thread is recorded", (tool, output) => {
    const source = chat()
      .user("ask")
      .says("first")
      .tool("call", tool, undefined, { status: "running" })
      .says("second")
      .spawned("a");
    expect(threadsUnder(source, working("run-1"))).toEqual({ first: ["a"] });
    source.returns("call", output);
    expect(threadsUnder(source, working("run-1"))).toEqual({ first: ["a"] });
  });

  it("stays open while calls on both sides of a message are out", () => {
    const source = chat()
      .user("ask")
      .says("first")
      .delegate("a", "running")
      .says("second")
      .delegate("b", "running")
      .spawned("b");
    expect(threadsUnder(source, working("run-1"))).toEqual({});
    source.returns("call-b", { taskId: "b" });
    expect(threadsUnder(source, working("run-1"))).toEqual({ second: ["b"] });
  });

  it("is the captain's first, and none before that is sent", () => {
    const source = chat().user("ask").delegate("a").spawned("a");
    expect(threadsUnder(source, working("run-1"))).toEqual({});
    source.says("reply", "running").spawned("b");
    expect(threadsUnder(source, working("run-1"))).toEqual({});
    source.returns("reply", { sentMessage: "reply" });
    expect(threadsUnder(source, working("run-1"))).toEqual({ reply: ["a", "b"] });
    expect(threadsUnder(source.says("more").spawned("c"))).toEqual({
      reply: ["a", "b"],
      more: ["c"],
    });
  });

  it("waits for a later message on its way, and falls back to the one before if it fails", () => {
    const source = chat().user("ask").says("first").spawned("a").says("second", "running");
    source.spawned("b");
    expect(threadsUnder(source, working("run-1"))).toEqual({ first: ["a"] });
    const sent = chat().user("ask").says("first").spawned("a").says("second").spawned("b");
    expect(threadsUnder(sent, working("run-1"))).toEqual({ first: ["a"], second: ["b"] });
    source.returns("second", { isError: true }, "failed");
    expect(threadsUnder(source, working("run-1"))).toEqual({ first: ["a", "b"] });
  });

  it("is what the user wrote last once the run is over without a message", () => {
    const source = chat().user("ask").spawned("a").user("also").spawned("b");
    expect(threadsUnder(source, working("run-1"))).toEqual({});
    // Also when a stop cut the message off.
    expect(threadsUnder(source.says("reply", "running"))).toEqual({ also: ["a", "b"] });
    const answered = chat().user("ask").says("reply").spawned("a").user("also").spawned("b");
    expect(threadsUnder(answered)).toEqual({ reply: ["a"], also: ["b"] });
  });

  it("does not hand a thread the user's next message started to the message before it", () => {
    expect(
      threadsUnder(
        chat().user("ask").says("reply").spawned("a").user("also").spawned("b").says("sure"),
      ),
    ).toEqual({ reply: ["a"], sure: ["b"] });
  });

  it("is never one of another run, also when a finished task started the run", () => {
    const woken = chat()
      .user("ask")
      .says("reply")
      .run("run-2")
      .wake("a finished")
      .delegate("b")
      .spawned("b");
    expect(threadsUnder(woken, working("run-2"))).toEqual({});
    expect(threadsUnder(woken.says("next"))).toEqual({ next: ["b"] });
    // Also when the user writes before the captain got to say anything.
    const interrupted = chat().wake("a finished").spawned("b").user("wait");
    expect(threadsUnder(interrupted, working("run-1"))).toEqual({});
    expect(threadsUnder(interrupted.says("sure"))).toEqual({ sure: ["b"] });
  });

  it("is none for a silent run nobody wrote in, unless T3 asks about that run again", () => {
    const silent = () =>
      chat().user("ask").says("reply").run("run-2").wake("a finished").delegate("b").spawned("b");
    const ended = [runOf("run-1", 0, 5), runOf("run-2", 10, 20)];
    const next = silent().run("run-3").wake("c finished").spawned("c").says("news");
    expect(threadsUnder(silent(), ended)).toEqual({});
    expect(threadsUnder(next, [...ended, runOf("run-3", 21)])).toEqual({ news: ["c"] });
    // Another run can come first.
    expect(
      threadsUnder(next.run("run-4").wake("no reply yet").says("rebuilding"), [
        ...ended,
        runOf("run-3", 21, 25),
        reminderOf("run-2", "run-4", 20.3),
      ]),
    ).toEqual({ news: ["c"], rebuilding: ["b"] });
  });

  it("is the one a reminder brings, and what the user wrote if that is silent too", () => {
    const source = chat().user("ask").delegate("a").spawned("a");
    const first = runOf("run-1", 0, 10);
    expect(threadsUnder(source, [first], 11)).toEqual({});
    expect(threadsUnder(source, [first], 17)).toEqual({ ask: ["a"] });
    const second = reminderOf("run-1", "run-2", 10.3);
    expect(threadsUnder(source, [first, second], 30)).toEqual({});
    expect(threadsUnder(source, [second, first], 30)).toEqual({});
    const silent = [first, reminderOf("run-1", "run-2", 10.3, 40)];
    expect(threadsUnder(source, silent, 41)).toEqual({});
    expect(threadsUnder(source, silent, 47)).toEqual({ ask: ["a"] });

    // Rows that showed there stay when a finished task wakes the captain later.
    const later = chat().user("ask").delegate("a").spawned("a").run("run-3").wake("a finished");
    later.says("done");
    expect(threadsUnder(later, [...silent, runOf("run-3", 90)], 95)).toEqual({ ask: ["a"] });

    const answered = source.run("run-2").wake("no reply yet").spawned("b").says("reply");
    expect(threadsUnder(answered, [first, second], 30)).toEqual({ reply: ["a", "b"] });
    expect(threadsUnder(answered, silent)).toEqual({ reply: ["a", "b"] });
  });

  it("is what the user wrote at once after a run that failed or was stopped", () => {
    const source = chat().user("ask").delegate("a").spawned("a");
    const stopped = runOf("run-1", 0, 10, { status: "interrupted" });
    expect(threadsUnder(source, [stopped], 10)).toEqual({ ask: ["a"] });
    source.run("run-2").user("go on").says("reply").spawned("b");
    expect(threadsUnder(source, [stopped, runOf("run-2", 11)], 12)).toEqual({
      ask: ["a"],
      reply: ["b"],
    });
    // One a restart cut short goes on in the next.
    const cut = chat().user("ask").spawned("a").run("run-2").wake("restarted").says("reply");
    const next = runOf("run-2", 300, undefined, {
      restartContinuationOfRunId: RunId.make("run-1"),
    });
    expect(threadsUnder(cut, [stopped, next], 310)).toEqual({ reply: ["a"] });
  });

  it("stays the old one when the user writes again before an answer", () => {
    const source = chat().user("ask").spawned("a").run("run-2").user("also").spawned("b");
    const runs = [runOf("run-1", 0, 10), runOf("run-2", 9)];
    expect(threadsUnder(source, runs, 17)).toEqual({ ask: ["a"] });
    expect(threadsUnder(source.says("reply"), runs, 18)).toEqual({ ask: ["a"], reply: ["b"] });
  });

  it("is none before the promotion or outside a captain", () => {
    const source = chat().user("ask").says("reply").spawned("a");
    const later = { promotedAt: DateTime.formatIso(DateTime.add(v2Now, { minutes: 1 })) };
    expect(captainMessageThreads(source.rows, later, environmentId, [], startMs, true).size).toBe(
      0,
    );
    expect(captainMessageThreads(source.rows, null, environmentId, [], startMs, true).size).toBe(0);
  });
});

describe("threads with a row", () => {
  it("are not those the captain only woke, stopped or read", () => {
    const source = chat()
      .user("ask")
      .says("reply")
      .delegate("a")
      .spawned("a")
      .spawned("b", { task: "b-again" })
      .tool("stop", "t3_thread_interrupt", { threadId: "c" })
      .tool("read", "t3_thread_read", { thread: { threadId: "d" } })
      .run("run-2")
      .wake("a finished")
      .says("a is done")
      .spawned("a", { task: "a-again" });
    expect(threadsUnder(source)).toEqual({ reply: ["a"] });
    // Nor while the call that writes to one is still out.
    const waking = chat()
      .user("ask")
      .says("reply")
      .tool("send", "t3_thread_send", undefined, { status: "running" })
      .spawned("a", { task: "a-again" });
    expect(threadsUnder(waking, working("run-1"))).toEqual({});
  });

  it("are the one a reply opened, after a silent sweep and reports from older threads", () => {
    const source = chat()
      .user("order hoses")
      .says("ordering")
      .delegate("hoses")
      .spawned("hoses")
      // A schedule starts a sweep, whose report the captain passes on to another chat.
      .run("run-2")
      .delegate("sweep")
      .spawned("sweep")
      .run("run-3")
      .wake("sweep finished")
      .sends("to-evergreen", "evergreen")
      .run("run-4")
      .wake("hoses finished")
      .says("hoses need you")
      .spawned("npm", { task: "npm-again" })
      .spawned("hoses", { task: "hoses-again" })
      .run("run-5")
      .wake("hoses finished again")
      .spawned("npm", { task: "npm-once-more" })
      .run("run-6")
      .wake("no reply yet")
      .run("run-7")
      .user("what is open")
      .says("checking")
      .delegate("needs")
      .spawned("needs");
    const runs = [
      runOf("run-1", 0, 5),
      runOf("run-2", 10, 15),
      runOf("run-3", 20, 25),
      runOf("run-4", 26, 30),
      runOf("run-5", 40, 45),
      reminderOf("run-5", "run-6", 45.3, 50),
      runOf("run-7", 60, 70),
    ];
    expect(threadsUnder(source, runs)).toEqual({ ordering: ["hoses"], checking: ["needs"] });
  });

  it("are those the captain wrote to as well, one for each turn", () => {
    const source = chat()
      .user("ask")
      .says("reply")
      .delegate("a")
      .spawned("a")
      .sends("send-1", "a", { messageId: "first" })
      .sends("send-2", "old", { messageId: "second" })
      .says("more")
      .sends("send-3", "old", { messageId: "third" })
      .run("run-2")
      .user("again")
      .says("on it")
      .sends("send-4", "a", { messageId: "fourth" });
    expect(threadsUnder(source)).toEqual({ reply: ["a", "old"], "on it": ["a"] });
    const rows = [...groupsOf(source).values()].flatMap(({ threads }) => threads);
    // A row opens its thread at the last message this turn sent it.
    expect(rows.map(({ messageId, isLatest }) => [messageId, isLatest])).toEqual([
      ["first", false],
      ["third", true],
      ["fourth", true],
    ]);
    // What the user writes in between gets its own answer, with its own rows.
    expect(
      threadsUnder(
        chat()
          .user("ask")
          .says("reply")
          .sends("send-1", "a")
          .user("also")
          .says("sure")
          .sends("send-2", "a"),
      ),
    ).toEqual({ reply: ["a"], sure: ["a"] });
  });

  it("stay one when a restart cuts the turn in two", () => {
    const source = chat().user("ask").says("reply").sends("send-1", "a");
    source.run("run-2").wake("restarted").says("back").sends("send-2", "a").sends("send-3", "b");
    const runs = [
      runOf("run-1", 0, 5, { status: "interrupted" }),
      runOf("run-2", 6, 20, { restartContinuationOfRunId: RunId.make("run-1") }),
    ];
    expect(threadsUnder(source, runs)).toEqual({ reply: ["a"], back: ["b"] });
  });

  it("stand under the closing note of a turn another agent asked for, once it is there", () => {
    const source = chat().asks("report").sends("send", "a").notes("having it checked");
    expect(threadsUnder(source, working("run-1"))).toEqual({});
    const ended = [runOf("run-1", 0, 5)];
    expect(threadsUnder(source, ended)).toEqual({ "having it checked": ["a"] });
    // An older server keeps that note to itself.
    expect(
      captainMessageThreads(source.rows, captain, environmentId, ended, startMs, false).size,
    ).toBe(0);
    // Its own text is no answer to the user.
    expect(threadsUnder(chat().user("ask").sends("send", "a").notes("done"))).toEqual({
      ask: ["a"],
    });
  });

  it("are the same before the chat has loaded, as far as they are known then", () => {
    const among = (
      source: ReturnType<typeof chat>,
      status: "running" | "completed",
      runId = "run-1",
    ) =>
      [
        ...captainMessageThreadsAmong(
          source.rows,
          captain,
          environmentId,
          { runId: RunId.make(runId), status },
          true,
        ).keys(),
      ].length;
    const said = chat().user("ask").sends("send", "a").says("reply");
    expect(among(said, "completed")).toBe(1);
    expect(among(said, "running")).toBe(1);
    // A closing note is one only once its turn is over.
    const noted = chat().asks("report").sends("send", "a").notes("having it checked");
    expect(among(noted, "completed")).toBe(1);
    expect(among(noted, "running")).toBe(0);
    expect(among(noted, "running", "run-2")).toBe(1);
    // What nobody answered has them below the question.
    expect(among(chat().user("ask").sends("send", "a"), "completed")).toBe(1);
  });

  it("do not include what a schedule opened without a word", () => {
    const scheduled = (says: boolean) => {
      const source = chat().user("nightly check");
      const row = source.rows[0]!;
      source.rows[0] = {
        ...row,
        item: { ...row.item, scheduledTaskId: "nightly" } as OrchestrationV2TurnItem,
      };
      source.delegate("a").spawned("a");
      return threadsUnder(says ? source.says("found something") : source);
    };
    expect(scheduled(false)).toEqual({});
    expect(scheduled(true)).toEqual({ "found something": ["a"] });
  });

  it("include launched threads and ones on a linked machine", () => {
    const source = chat()
      .user("ask")
      .says("reply")
      .tool("launch", "t3_thread_launch", {
        threadId: "far",
        link: "[Far](t3-thread://v2/other-machine/far)",
      })
      .tool("create", "create_threads", {
        threads: [{ threadId: "x" }, { status: "rolled_back" }, { threadId: "y" }],
      });
    expect(
      groupsOf(source)
        .get("reply")
        ?.threads.map(({ ref }) => `${ref.environmentId} ${ref.threadId}`),
    ).toEqual(["other-machine far", `${environmentId} x`, `${environmentId} y`]);
  });
});

describe("rows that arrive", () => {
  const under = (source: ReturnType<typeof chat>, anchor = "reply") =>
    groupsOf(source).get(anchor)?.threads ?? [];

  it("appear one by one in the order they started, and only once", () => {
    const source = chat().user("ask").says("reply").spawned("a");
    const opened = advanceCaptainMessageThreads(undefined, groupsOf(source), true, 1000);
    expect(captainThreadEnterDelay(opened, under(source)[0]!, 1000)).toBeNull();

    source.spawned("c", { at: 9 }).spawned("b", { at: 8 });
    const arrived = advanceCaptainMessageThreads(opened, groupsOf(source), true, 5000);
    const delays = under(source).map((thread) => captainThreadEnterDelay(arrived, thread, 5000));
    expect(under(source).map(({ ref }) => ref.threadId as string)).toEqual(["a", "b", "c"]);
    expect(delays).toEqual([null, 0, 90]);
    // A row that mounts again, as scrolling back does, just stands there, also right away.
    expect(under(source).map((row) => captainThreadEnterDelay(arrived, row, 5200))).toEqual([
      null,
      null,
      null,
    ]);
    const next = advanceCaptainMessageThreads(arrived, groupsOf(source), true, 6000);
    expect(next.enterAtMs.size).toBe(0);
    expect(next.groups.get("reply")).toBe(arrived.groups.get("reply"));
  });

  it("never hold the last of many back for long", () => {
    const source = chat().user("ask").says("reply");
    const opened = advanceCaptainMessageThreads(undefined, groupsOf(source), true, 0);
    for (let index = 0; index < 20; index += 1) source.spawned(`t${index}`);
    const state = advanceCaptainMessageThreads(opened, groupsOf(source), true, 0);
    const delays = under(source).map((thread) => captainThreadEnterDelay(state, thread, 0)!);
    expect(delays).toEqual([...delays].sort((left, right) => left - right));
    expect(Math.max(...delays)).toBeLessThan(500);
  });

  it("are the ones a message brings, not those of a chat catching up or of its history", () => {
    const source = chat().user("ask").spawned("a");
    const cached = advanceCaptainMessageThreads(
      undefined,
      groupsOf(source, working("run-1")),
      false,
      0,
    );
    source.spawned("b");
    const live = advanceCaptainMessageThreads(cached, groupsOf(source, working("run-1")), true, 0);
    expect(live.enterAtMs.size).toBe(0);

    // Those that waited for the captain's message come in with it.
    source.says("reply");
    const sent = advanceCaptainMessageThreads(live, groupsOf(source, working("run-1")), true, 0);
    expect(under(source).map((thread) => captainThreadEnterDelay(sent, thread, 0))).toEqual([
      0, 90,
    ]);

    const long = chat();
    for (let index = 0; index < 60; index += 1) long.says(`m${index}`);
    long.spawned("newest");
    const latest = advanceCaptainMessageThreads(undefined, groupsOf(long), true, 0);
    const withHistory = chat().user("old").says("older").spawned("ancient");
    withHistory.rows.push(...long.rows);
    expect(
      advanceCaptainMessageThreads(latest, groupsOf(withHistory), true, 0).enterAtMs.size,
    ).toBe(0);
  });
});

describe("what a row of a thread that was written to says", () => {
  const at = (seconds: number) => DateTime.makeUnsafe(startMs + seconds * 1000);
  const shellOf = (patch: Partial<OrchestrationV2ThreadShell>): EnvironmentThreadShell => ({
    ...scopeThreadShell(environmentId, {
      ...v2ThreadShell,
      id: ThreadId.make("a"),
      latestRunId: RunId.make("child-run"),
      activityRunStatus: null,
      ...patch,
    }),
    connectionPhase: "connected",
  });
  const running = shellOf({ status: "running", activityRunStatus: "running" });
  const statesOf = (source: ReturnType<typeof chat>, shell: EnvironmentThreadShell | null) =>
    [...groupsOf(source).values()].flatMap(({ threads }) =>
      threads.map((thread) => captainMessageThreadView(thread, shell).status),
    );
  const woken = (status: OrchestrationV2TurnItem["status"], task = "a-again") =>
    chat()
      .user("ask")
      .says("reply")
      .delegate("a")
      .spawned("a", { status: "completed" })
      .run("run-2")
      .user("again")
      .says("on it")
      .sends("send", "a", { taskId: task })
      .spawned("a", { task: "a-again", status });

  it("is how this work goes, while the row of the work before keeps its end", () => {
    // The thread's last run ended before this message, so that is not how this one went.
    const before = shellOf({ status: "completed", latestRunCompletedAt: at(5) });
    expect(statesOf(woken("running"), before)).toEqual(["done", "working"]);
    expect(statesOf(woken("running"), running)).toEqual(["done", "working"]);
    const after = shellOf({ status: "failed", latestRunCompletedAt: at(60) });
    expect(statesOf(woken("failed"), after)).toEqual(["done", "failed"]);
    expect(statesOf(woken("completed"), null)).toEqual(["done", "done"]);
  });

  it("is shared by messages that went to the same task", () => {
    const steered = (status: OrchestrationV2TurnItem["status"]) =>
      chat()
        .user("ask")
        .says("reply")
        .sends("send-1", "a", { taskId: "task" })
        .spawned("a", { task: "task", status })
        .run("run-2")
        .user("also")
        .says("told it")
        .sends("send-2", "a", { taskId: "task" });
    expect(statesOf(steered("running"), running)).toEqual(["working", "working"]);
    const ended = shellOf({ status: "completed", latestRunCompletedAt: at(60) });
    // Also when its record never heard of the end.
    expect(statesOf(steered("running"), ended)).toEqual(["done", "done"]);
    expect(statesOf(steered("completed"), ended)).toEqual(["done", "done"]);
  });

  it("follows the thread itself without a record, and is none once that says nothing", () => {
    const source = chat().user("ask").says("reply").sends("send-1", "a");
    const ended = shellOf({ status: "completed", latestRunCompletedAt: at(60) });
    expect(statesOf(source, running)).toEqual(["working"]);
    expect(statesOf(source, ended)).toEqual(["done"]);
    expect(statesOf(source, shellOf({ status: "completed", latestRunCompletedAt: at(1) }))).toEqual(
      [null],
    );
    source.run("run-2").user("again").says("on it").sends("send-2", "a");
    expect(statesOf(source, running)).toEqual([null, "working"]);
  });

  it("is none for another project's chat, whatever it is doing", () => {
    const source = chat().user("ask").says("told them").sends("send", "a");
    const other = shellOf({ status: "running", activityRunStatus: "running", captain });
    expect(statesOf(source, other)).toEqual([null]);
  });
});

describe("what a row says", () => {
  const shellOf = (patch: Partial<OrchestrationV2ThreadShell>): EnvironmentThreadShell => ({
    ...scopeThreadShell(environmentId, {
      ...v2ThreadShell,
      id: ThreadId.make("a"),
      title: "Renamed",
      latestRunId: RunId.make("child-run"),
      ...patch,
    }),
    connectionPhase: "connected",
  });
  const [recorded] = groupsOf(chat().user("ask").says("reply").spawned("a")).get("reply")!.threads;
  const stateOf = (shell: EnvironmentThreadShell | null) =>
    captainMessageThreadView(recorded!, shell).status;

  it("is the thread's live state and current title", () => {
    const running = shellOf({ status: "running", activityRunStatus: "running" });
    expect(captainMessageThreadView(recorded!, running)).toEqual({
      title: "Renamed",
      status: "working",
    });
    expect(stateOf(shellOf({ status: "completed", activityRunStatus: null }))).toBe("done");
    // Between turns it still waits for agents it started, and its task with it.
    expect(
      stateOf(shellOf({ status: "completed", activityRunStatus: null, runningSubagentCount: 1 })),
    ).toBe("working");
    expect(stateOf(shellOf({ status: "failed", activityRunStatus: null }))).toBe("failed");
    expect(stateOf(shellOf({ status: "interrupted", activityRunStatus: null }))).toBe("stopped");
    expect(captainMessageThreadStatusText("stopped", mSource)).toBe("Stopped");
  });

  it("falls back to the record while the thread itself is not here", () => {
    expect(captainMessageThreadView(recorded!, null)).toEqual({
      title: "Title of a",
      status: "working",
    });
    // Its shell can arrive before its first run.
    expect(stateOf(shellOf({ status: "idle", latestRunId: null }))).toBe("working");
  });
});

it("starts over when a chat is opened again, and waits for the message its rows go under", () => {
  vi.useFakeTimers({ now: startMs });
  try {
    const registry = AtomRegistry.make();
    const source = chat().user("ask").says("reply").spawned("a");
    const items = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>([...source.rows]).pipe(
      Atom.keepAlive,
    );
    const status = Atom.make<EnvironmentThreadStatus>("live").pipe(Atom.keepAlive);
    const shell = Atom.make(scopeThreadShell(environmentId, { ...v2ThreadShell, captain }));
    const outlineOf = (run: CaptainRun) =>
      ({
        environmentId,
        projection: { ...v2Projection, runs: [run] },
      }) as unknown as EnvironmentThreadOutline;
    const outline = Atom.make(outlineOf(runOf("run-2", 0))).pipe(Atom.keepAlive);
    const atoms = createCaptainMessageThreadAtoms({
      turnItemsAtom: () => items,
      threadOutlineAtom: () => outline,
      threadStatusAtom: () => status,
      threadShellAtom: () => shell,
      runningCaptainAtom: () => Atom.make(null),
      serverConfigValueAtom: () => Atom.make(null),
    });
    const ref = { environmentId, threadId: v2ThreadId };
    const threads = atoms.captainMessageThreadsAtom(ref);
    const close = registry.mount(threads);
    expect(registry.get(threads).enterAtMs.size).toBe(0);
    registry.set(items, [...source.spawned("b").rows]);
    expect([...registry.get(threads).enterAtMs.keys()]).toEqual(["record-b"]);

    registry.set(items, [...source.run("run-2").user("again").rows]);
    registry.set(items, [...source.spawned("early").rows]);
    expect(registry.get(threads).groups.has("again")).toBe(false);
    registry.set(outline, outlineOf(runOf("run-2", 0, 0)));
    expect(registry.get(threads).groups.has("again")).toBe(false);
    vi.advanceTimersByTime(6_100);
    expect(registry.get(threads).groups.get("again")?.threads).toHaveLength(1);
    expect([...registry.get(threads).enterAtMs.keys()]).toContain("record-early");
    close();
    vi.runAllTimers();

    registry.set(items, [...source.run("run-3").says("later").spawned("c").rows]);
    const reopened = registry.mount(threads);
    expect(registry.get(threads).groups.get("later")?.threads).toHaveLength(1);
    expect(registry.get(threads).enterAtMs.size).toBe(0);
    reopened();
    registry.dispose();
  } finally {
    vi.useRealTimers();
  }
});

describe("messages between a captain and chats it does not run", () => {
  const source = chat()
    .user("ask")
    .says("answer")
    .delegate("a")
    .spawned("a")
    .sends("to worker", "a")
    .sends("to evergreen", "evergreen")
    .sends("to running", "taken-over");
  const sent = captainSentElsewhereIn(
    source.rows,
    captain,
    environmentId,
    ({ threadId }) => threadId === "taken-over",
  );

  it("are only those to threads it does not run", () => {
    expect([...sent]).toEqual(["to evergreen"]);
  });
});

it("a send is no message until its thread is known to be another captain's", () => {
  const registry = AtomRegistry.make();
  const source = chat().sends("send", "evergreen");
  const shellOf = (id: string, extra: object = {}) =>
    scopeThreadShell(environmentId, { ...v2ThreadShell, id: ThreadId.make(id), ...extra });
  const target = Atom.make<EnvironmentThreadShell | null>(null).pipe(Atom.keepAlive);
  const atoms = createCaptainMessageThreadAtoms({
    turnItemsAtom: () => Atom.make(source.rows),
    threadOutlineAtom: () => Atom.make(null),
    threadStatusAtom: () => Atom.make<EnvironmentThreadStatus>("live"),
    threadShellAtom: ({ threadId }) =>
      threadId === v2ThreadId ? Atom.make(shellOf(v2ThreadId, { captain })) : target,
    runningCaptainAtom: () => Atom.make(null),
    serverConfigValueAtom: () => Atom.make(null),
  });
  const sent = atoms.captainSentElsewhereAtom({ environmentId, threadId: v2ThreadId });
  registry.mount(sent);
  expect(registry.get(sent).size).toBe(0);
  registry.set(target, shellOf("evergreen"));
  expect([...registry.get(sent).keys()]).toEqual(["send"]);
  registry.dispose();
});
