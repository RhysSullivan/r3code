import {
  type EnvironmentId,
  MessageId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import { captainClosingNotes } from "@t3tools/shared/captainReply";
import { replaceThreadLinks, threadLinkLabelText } from "@t3tools/shared/threadLinks";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import {
  compactDynamicToolOutput,
  MESSAGE_USER_TOOL_NAME,
  sentMessageFromToolItem,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { msg, type M } from "gt-i18n";

import { deadlineStore, toServerClock } from "../clock.ts";
import { threadActionReference } from "../work-log/itemDetail.ts";
import { canShowCaptainWork, type CaptainSentElsewhere } from "./captain.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  type ThreadRunSummary,
  delegatedChildIsWorking,
  type EnvironmentThreadOutline,
  type EnvironmentThreadShell,
} from "./models.ts";
import { sameData } from "./sameData.ts";
import { formatSubagentDisplayTitle } from "./subagentDisplay.ts";
import type { EnvironmentThreadStatus } from "./threadState.ts";
import { isSubagentShellActive } from "./threadSubagents.ts";

type Row = OrchestrationV2ProjectedTurnItem;

/** How soon after a silent run T3 has asked the captain again for the missing message. */
const FOLLOW_UP_MS = 6_000;

export type CaptainRun = Pick<
  OrchestrationV2ThreadProjection["runs"][number],
  "id" | "status" | "requestedAt" | "completedAt" | "restartContinuationOfRunId" | "userMessageId"
>;

const isUnfinished = ({ status }: CaptainRun) =>
  status === "preparing" ||
  status === "queued" ||
  status === "starting" ||
  status === "running" ||
  status === "waiting";

/** Until when a run that completed may still be followed up. */
const followUpEndMs = (run: CaptainRun) =>
  run.status === "completed" && run.completedAt !== null
    ? DateTime.toEpochMillis(run.completedAt) + FOLLOW_UP_MS
    : null;

/** Starts the id of the message T3 asks a silent captain again with; the run it is about follows. */
const REMINDER_MESSAGE_PREFIX = "message:captain-unanswered:";

/** The run this one goes on for: T3 asks about it again, or a restart had cut it short. */
const goesOnFor = ({ restartContinuationOfRunId, userMessageId }: CaptainRun): string | undefined =>
  restartContinuationOfRunId ??
  (userMessageId.startsWith(REMINDER_MESSAGE_PREFIX)
    ? userMessageId.slice(REMINDER_MESSAGE_PREFIX.length)
    : undefined);

/** A thread a captain put to work for one of its messages, by opening it or writing to it. */
export interface CaptainMessageThread {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  /** Where the thread opens, in the terms of `subagentThreadTarget`. */
  readonly target: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">;
  /** The records that name it. A row that is new brings none seen before. */
  readonly sources: ReadonlyArray<string>;
  /** When it was put to work. Rows sort by it, so a new one always goes below the others. */
  readonly atMs: number;
  /** Its title then, for a thread this client does not hold. */
  readonly title: string | null;
  /** How far the record of this work got. */
  readonly recordedStatus: OrchestrationV2Subagent["status"] | null;
  /** The last message the captain sent it here, which is where the thread opens. */
  readonly messageId: MessageId | null;
  /** When that one was sent: how a run ended before then says nothing about it. */
  readonly sentAtMs: number | null;
  /** Whether the captain has not put it to work again since, so what it does now is this work. */
  readonly isLatest: boolean;
}

/** A row before the rest of the chat is known. */
interface ThreadWork extends Omit<CaptainMessageThread, "isLatest"> {
  /** The task its record goes by. Several messages can go to one task. */
  readonly taskId: string | undefined;
}

export interface CaptainMessageThreadGroup {
  readonly threads: ReadonlyArray<CaptainMessageThread>;
}

interface Segment {
  /** What its rows stand under. Null while the captain's message is on its way. */
  anchor: string | null;
  /** The captain's own message, sent or still on its way. */
  answered: boolean;
  runId: RunId | null;
  /** The user wrote in its run and has no answer so far. */
  written: boolean;
  readonly threads: Array<ThreadWork>;
}

const itemMs = (at: DateTime.Utc | null | undefined, item: OrchestrationV2TurnItem) =>
  DateTime.toEpochMillis(at ?? item.updatedAt);

/** The title a link had when a tool returned it. */
function linkTitle(link: string | undefined): string | null {
  let title: string | null = null;
  replaceThreadLinks(link ?? "", (_link, label) => {
    title ??= label ? threadLinkLabelText(label) : null;
    return undefined;
  });
  return title;
}

type ToolItem = Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;

// Every update of a running captain walks all of its rows, and reading a result parses it.
const threadsByToolItem = new WeakMap<ToolItem, ReturnType<typeof readToolItemThreads>>();

function threadsOfToolItem(item: ToolItem, environmentId: EnvironmentId) {
  let threads = threadsByToolItem.get(item);
  if (threads === undefined) {
    threads = readToolItemThreads(item, environmentId);
    threadsByToolItem.set(item, threads);
  }
  return threads;
}

/** The tools that open a thread, which can be recorded before the call returns. */
const OPENING_TOOLS: ReadonlySet<string | null> = new Set([
  "create_threads",
  "delegate_task",
  "t3_thread_launch",
]);

/** The tools that write to a thread there already is. */
const SENDING_TOOLS: ReadonlySet<string | null> = new Set([
  "t3_thread_send",
  "t3_thread_send_attachments",
]);

/** The threads a finished tool call launched or wrote to. A delegated one has its own record. */
function readToolItemThreads(
  item: ToolItem,
  environmentId: EnvironmentId,
): ReadonlyArray<ThreadWork> {
  const tool = resolveT3McpToolId(item.toolName);
  const of = (ref: ScopedThreadRef, title: string | null): ThreadWork => ({
    key: threadKey(ref),
    ref,
    target:
      ref.environmentId === environmentId
        ? { childThreadId: ref.threadId }
        : { childThreadId: null, remoteChild: { ...ref, label: "" } },
    sources: [item.id],
    atMs: itemMs(item.completedAt, item),
    title,
    recordedStatus: null,
    messageId: null,
    sentAtMs: null,
    taskId: undefined,
  });
  switch (tool) {
    case "t3_thread_send":
    case "t3_thread_send_attachments":
    case "t3_thread_launch": {
      const found = threadActionReference(item, environmentId);
      if (found === null) return [];
      const ref = {
        environmentId: found.environmentId ?? environmentId,
        threadId: found.threadId,
      };
      const output = compactDynamicToolOutput(item.output, item.toolName);
      const thread = of(ref, linkTitle(output?.link));
      if (!SENDING_TOOLS.has(tool)) return [thread];
      return [
        {
          ...thread,
          messageId: (output?.messageId as MessageId | undefined) ?? null,
          sentAtMs: itemMs(item.startedAt, item),
          taskId: output?.taskId,
        },
      ];
    }
    case "create_threads": {
      if (item.status !== "completed") return [];
      const output = compactDynamicToolOutput(item.output, item.toolName);
      if (output?.isError) return [];
      return (output?.threads ?? []).flatMap(({ threadId, status }) =>
        threadId === undefined || status === "rolled_back"
          ? []
          : [of({ environmentId, threadId: threadId as ThreadId }, null)],
      );
    }
    default:
      return [];
  }
}

function threadOfSubagentItem(
  item: Extract<OrchestrationV2TurnItem, { type: "subagent" }>,
  environmentId: EnvironmentId,
): ThreadWork | null {
  const { childThreadId, remoteChild } = item;
  const ref =
    childThreadId !== null
      ? { environmentId, threadId: childThreadId }
      : remoteChild !== undefined
        ? { environmentId: remoteChild.environmentId, threadId: remoteChild.threadId }
        : null;
  if (ref === null) return null;
  return {
    key: threadKey(ref),
    ref,
    target: { childThreadId, ...(remoteChild === undefined ? {} : { remoteChild }) },
    sources: [item.id],
    atMs: itemMs(item.startedAt, item),
    title: item.title || remoteChild?.title || null,
    recordedStatus: item.status,
    messageId: null,
    sentAtMs: null,
    taskId: item.subagentId,
  };
}

const withoutKind = (id: string) => id.slice(id.indexOf(":") + 1);

/** Whether the record is of the thread being opened. Later work in it is recorded as well. */
const isOpening = (item: Extract<OrchestrationV2TurnItem, { type: "subagent" }>) =>
  item.origin === "provider_native" ||
  (item.childThreadId !== null && withoutKind(item.childThreadId) === withoutKind(item.subagentId));

/**
 * The threads a captain put to work in each turn, one row for each, by the id of the item that sent
 * its message or, with `showsNotes`, of the closing note a turn another agent asked for ends in. A
 * turn without either has them below what the user wrote in it, and else has no row for them.
 */
export function captainMessageThreads(
  rows: ReadonlyArray<Row>,
  captain: ThreadCaptain | null | undefined,
  environmentId: EnvironmentId,
  runs: ReadonlyArray<CaptainRun>,
  nowMs: number,
  showsNotes: boolean,
): ReadonlyMap<string, CaptainMessageThreadGroup> {
  if (captain == null) return new Map();
  const promotedAtMs = Date.parse(captain.promotedAt);
  const byId = new Map<string, CaptainRun>(runs.map((run) => [run.id, run]));
  const followUps = new Map(runs.map((run) => [goesOnFor(run), run]));
  const isActive = (runId: RunId | null) => {
    const run = runId === null ? undefined : byId.get(runId);
    return run !== undefined && isUnfinished(run);
  };
  /** The run that goes on for this one, unless it came after the rows were shown without it. */
  const followUpOf = (run: CaptainRun) => {
    const next = followUps.get(run.id);
    const endMs = followUpEndMs(run);
    return next !== undefined &&
      (next.restartContinuationOfRunId === run.id ||
        (endMs !== null && DateTime.toEpochMillis(next.requestedAt) <= endMs))
      ? next
      : undefined;
  };
  const written = new Set<RunId | null>();
  /** Whether no message can come for what this run opened. Once true, it stays true. */
  const isSilent = (runId: RunId | null) => {
    let run = runId === null ? undefined : byId.get(runId);
    while (run !== undefined) {
      if (isUnfinished(run)) return false;
      const next = followUpOf(run);
      if (next === undefined) {
        const leftMs = (followUpEndMs(run) ?? nowMs) - nowMs;
        // A clock that is far off must not hide them for good.
        return leftMs <= 0 || leftMs > 2 * FOLLOW_UP_MS;
      }
      if (written.has(next.id)) return true;
      run = next;
    }
    return true;
  };
  const segments = new Set<Segment>();
  const current = new Map<string | null, Segment>();
  // A thread's record can come after the captain's next message, so the call that opened it places
  // it, by the task it returned.
  const byTask = new Map<string, Segment>();
  /** Where the calls stand that have yet to return. */
  const open = new Set<Segment>();
  const opened = new Map<string, Segment>();
  /** By turn, the row each thread has in it. The user's next message starts over. */
  const byTurn = new Map<string | null, Map<string, Segment>>();
  const latest = new Map<string, Segment>();
  const records = new Map<string, OrchestrationV2Subagent["status"]>();

  /** What the run this one goes on for left without a message. */
  const leftFor = (runId: RunId | null, byUser: boolean): Segment | undefined => {
    let run = runId === null ? undefined : byId.get(runId);
    while (run !== undefined) {
      const before = byId.get(goesOnFor(run) ?? "");
      if (before === undefined || isUnfinished(before)) return undefined;
      const segment = current.get(before.id);
      if (segment !== undefined) {
        const stays = segment.written && (byUser || followUpOf(before) !== run);
        return segment.answered || stays ? undefined : segment;
      }
      run = before;
    }
    return undefined;
  };
  const segmentOf = (runId: RunId | null, byUser = false) => {
    let segment = current.get(runId);
    if (segment === undefined) {
      segment = leftFor(runId, byUser) ?? {
        anchor: null,
        answered: false,
        runId,
        written: false,
        threads: [],
      };
      current.set(runId, segment);
    }
    return segment;
  };
  /** Threads the captain has not spoken for yet go on to the message that begins here. */
  const begin = (runId: RunId | null, anchor: string | null, by: "captain" | "user") => {
    if (current.get(runId)?.answered) current.delete(runId);
    const segment = segmentOf(runId, by === "user");
    segment.anchor = anchor;
    segment.answered = by === "captain";
    segment.runId = runId;
    segment.written = by === "user";
    segments.delete(segment);
    segments.add(segment);
  };
  /** The first of the runs that go on for each other. */
  const turnOf = (runId: RunId | null): string | null => {
    let turn: string | null = runId;
    for (let run = byId.get(turn ?? ""); run !== undefined;) {
      const before = goesOnFor(run);
      if (before === undefined) break;
      turn = before;
      run = byId.get(before);
    }
    return turn;
  };
  const add = (segment: Segment, runId: RunId | null, thread: ThreadWork) => {
    const { key } = thread;
    const isSend = thread.sentAtMs !== null;
    const turn = turnOf(runId);
    const inTurn = byTurn.get(turn) ?? new Map<string, Segment>();
    byTurn.set(turn, inTurn);
    const owner =
      (isSend ? undefined : opened.get(key)) ??
      (segment.threads.some((known) => known.key === key) ? segment : inTurn.get(key)) ??
      segment;
    if (!isSend) opened.set(key, owner);
    if (isSend || !latest.has(key)) latest.set(key, owner);
    inTurn.set(key, owner);
    const index = owner.threads.findIndex((known) => known.key === key);
    const known = owner.threads[index];
    if (known === undefined) {
      owner.threads.push(thread);
      return;
    }
    // The row is about what the thread was last asked to do.
    const work = isSend || known.sentAtMs === null ? thread : known;
    owner.threads[index] = {
      ...known,
      sources: [...known.sources, ...thread.sources],
      atMs: Math.min(known.atMs, thread.atMs),
      title: thread.title ?? known.title,
      recordedStatus: isSend ? null : (work.recordedStatus ?? known.recordedStatus),
      messageId: work.messageId ?? known.messageId,
      sentAtMs: work.sentAtMs,
      taskId: isSend ? thread.taskId : (work.taskId ?? known.taskId),
    };
  };

  const recent = rows.flatMap(({ item }) =>
    // What came before the promotion shows in full, its subagents included.
    itemMs(item.startedAt, item) < promotedAtMs ? [] : [item],
  );
  const notes: ReadonlySet<OrchestrationV2TurnItem> = showsNotes
    ? captainClosingNotes(
        recent.filter(
          ({ runId }) => (byId.get(runId ?? "")?.status ?? "completed") === "completed",
        ),
      )
    : new Set();
  for (const item of recent) {
    if (item.type === "user_message") {
      if (item.createdBy !== "user") continue;
      // A schedule writes in the user's name.
      if (item.scheduledTaskId !== undefined) continue;
      begin(item.runId, item.messageId, "user");
      byTurn.delete(turnOf(item.runId));
      written.add(item.runId);
    } else if (item.type === "assistant_message") {
      if (!notes.has(item)) continue;
      begin(item.runId, item.messageId, "captain");
    } else if (item.type === "dynamic_tool") {
      const tool = resolveT3McpToolId(item.toolName);
      const running =
        (item.status === "pending" || item.status === "running") && isActive(item.runId);
      if (item.status === "completed" && sentMessageFromToolItem(item) !== undefined) {
        begin(item.runId, item.id, "captain");
      } else if (tool === MESSAGE_USER_TOOL_NAME) {
        if (running) begin(item.runId, null, "captain");
      } else if (OPENING_TOOLS.has(tool)) {
        const segment = segmentOf(item.runId);
        if (running) open.add(segment);
        const taskId =
          tool === "delegate_task"
            ? compactDynamicToolOutput(item.output, item.toolName)?.taskId
            : undefined;
        if (taskId !== undefined) byTask.set(taskId, segment);
        for (const thread of threadsOfToolItem(item, environmentId)) {
          add(segment, item.runId, thread);
        }
      } else if (SENDING_TOOLS.has(tool)) {
        for (const thread of threadsOfToolItem(item, environmentId)) {
          add(segmentOf(item.runId), item.runId, thread);
        }
      }
    } else if (item.type === "subagent") {
      records.set(item.subagentId, item.status);
      const known = byTask.get(item.subagentId);
      // With calls on both sides of a message out, the one that returns says whose it is.
      if (known === undefined && (!isOpening(item) || open.size > 1)) continue;
      const thread = threadOfSubagentItem(item, environmentId);
      if (thread === null) continue;
      add(known ?? [...open][0] ?? segmentOf(item.runId), item.runId, thread);
    }
  }

  const groups = new Map<string, CaptainMessageThreadGroup>();
  for (const segment of segments) {
    const { anchor, runId, threads, written: byUser } = segment;
    if (anchor === null || threads.length === 0 || (byUser && !isSilent(runId))) continue;
    groups.set(anchor, {
      threads: threads
        .map(({ taskId, recordedStatus, ...thread }) => ({
          ...thread,
          recordedStatus: records.get(taskId ?? "") ?? recordedStatus,
          isLatest: latest.get(thread.key) === segment,
        }))
        .sort((left, right) => left.atMs - right.atMs),
    });
  }
  return groups;
}

/**
 * The messages in `rows` that went to a chat this captain does not run, such as another project's.
 * One to a thread it runs stays between them, also after the thread left the captain.
 */
export function captainSentElsewhereIn(
  rows: ReadonlyArray<Row>,
  captain: ThreadCaptain | null | undefined,
  environmentId: EnvironmentId,
  runsThread: (thread: ScopedThreadRef) => boolean,
): CaptainSentElsewhere {
  const sent: Array<[OrchestrationV2TurnItem["id"], ThreadWork]> = [];
  if (captain == null) return new Set();
  const promotedAtMs = Date.parse(captain.promotedAt);
  const own = new Set<string>();
  for (const { item } of rows) {
    if (item.type === "subagent") {
      const thread = threadOfSubagentItem(item, environmentId);
      if (thread !== null) own.add(thread.key);
    } else if (item.type === "system_notice") {
      const { captainThread } = item;
      if (captainThread !== undefined) {
        own.add(threadKey({ environmentId, threadId: captainThread.threadId }));
      }
    } else if (
      item.type === "dynamic_tool" &&
      resolveT3McpToolId(item.toolName) === "t3_thread_send" &&
      itemMs(item.startedAt, item) >= promotedAtMs
    ) {
      for (const thread of threadsOfToolItem(item, environmentId)) sent.push([item.id, thread]);
    }
  }
  return new Set(
    sent.flatMap(([id, { key, ref }]) => (own.has(key) || runsThread(ref) ? [] : [id])),
  );
}

/**
 * What a captain's chat says of its runs before they have loaded: how the latest one stands, which
 * is the only one that can be unfinished.
 */
export const captainRunsBeforeLoad = (
  latestRun: Pick<ThreadRunSummary, "runId" | "status"> | null | undefined,
): ReadonlyArray<CaptainRun> =>
  latestRun == null
    ? []
    : [
        {
          id: latestRun.runId,
          status: latestRun.status,
          requestedAt: DateTime.makeUnsafe(0),
          completedAt: null,
          userMessageId: MessageId.make(`before-load:${latestRun.runId}`),
        },
      ];

/**
 * The same for part of a chat whose runs are not loaded, so that its messages have their full height
 * before the chat is there.
 */
export const captainMessageThreadsAmong = (
  rows: ReadonlyArray<Row>,
  captain: ThreadCaptain | null | undefined,
  environmentId: EnvironmentId,
  latestRun: Pick<ThreadRunSummary, "runId" | "status"> | null | undefined,
  showsNotes: boolean,
): ReadonlyMap<string, CaptainMessageThreadGroup> =>
  captainMessageThreads(
    rows,
    captain,
    environmentId,
    captainRunsBeforeLoad(latestRun),
    // Later than anything a run that ended could still wait for.
    Number.MAX_SAFE_INTEGER,
    showsNotes,
  );

/** How late a new row may mount and still appear with motion. Later, it is one that came back. */
const ENTER_GRACE_MS = 100;
/** How far apart rows of one update start to appear. */
const ENTER_STEP_MS = 90;
/** The most a burst holds its last row back. */
const ENTER_SPREAD_MS = 450;
/** Calls run side by side, so a thread can be recorded this long after one that started later. */
const ENTER_LATE_MS = 10_000;

export interface CaptainMessageThreadsState {
  readonly groups: ReadonlyMap<string, CaptainMessageThreadGroup>;
  /** When each row that arrived in front of the user starts to appear, by its first source. */
  readonly enterAtMs: ReadonlyMap<string, number>;
  readonly live: boolean;
  readonly seen: ReadonlySet<string>;
  readonly newestAtMs: number;
}

/**
 * Takes in the rows of an update and says which of them the user sees arrive. Those are the ones
 * put to work after everything the open, up-to-date chat had: what a chat opens with, catches up on
 * after a reconnect or loads from its history is there already.
 */
export function advanceCaptainMessageThreads(
  previous: CaptainMessageThreadsState | undefined,
  groups: ReadonlyMap<string, CaptainMessageThreadGroup>,
  live: boolean,
  nowMs: number,
): CaptainMessageThreadsState {
  const all = [...groups.values()].flatMap(({ threads }) => threads);
  const fresh = all.filter(({ sources }) => !sources.some((source) => previous?.seen.has(source)));
  const arriving =
    previous?.live === true && live
      ? fresh
          .filter(({ atMs }) => atMs >= previous.newestAtMs - ENTER_LATE_MS)
          .sort((left, right) => left.atMs - right.atMs)
      : [];
  const enterAtMs = new Map(
    [...(previous?.enterAtMs ?? [])].filter(([, at]) => at + ENTER_GRACE_MS > nowMs),
  );
  const step = Math.min(ENTER_STEP_MS, ENTER_SPREAD_MS / arriving.length);
  let next = Math.max(nowMs, ...[...enterAtMs.values()].map((at) => at + step));
  for (const { sources } of arriving) {
    enterAtMs.set(sources[0]!, next);
    next += step;
  }
  // Rows compare by reference, so a message keeps its group until something in it changed.
  const kept = new Map(
    [...groups].map(([anchor, group]) => {
      const old = previous?.groups.get(anchor);
      return [anchor, old !== undefined && sameData(old, group) ? old : group] as const;
    }),
  );
  return {
    groups: kept,
    enterAtMs,
    live,
    seen: new Set([...(previous?.seen ?? []), ...all.flatMap(({ sources }) => sources)]),
    newestAtMs: all.reduce((newest, { atMs }) => Math.max(newest, atMs), previous?.newestAtMs ?? 0),
  };
}

/** How long until a row starts to appear, negative when it mounts a little late. Null for one that just stands there. */
export function captainThreadEnterDelay(
  state: CaptainMessageThreadsState,
  thread: CaptainMessageThread,
  nowMs: number,
): number | null {
  const source = thread.sources.find((id) => state.enterAtMs.has(id));
  const at = source === undefined ? undefined : state.enterAtMs.get(source);
  return at === undefined || at + ENTER_GRACE_MS <= nowMs ? null : at - nowMs;
}

export type CaptainMessageThreadStatus = "working" | "done" | "failed" | "stopped";

export interface CaptainMessageThreadView {
  readonly title: string | null;
  /** Null when nothing is known. */
  readonly status: CaptainMessageThreadStatus | null;
}

function endedStatus(
  status: OrchestrationV2Subagent["status"] | EnvironmentThreadShell["source"]["status"] | null,
): CaptainMessageThreadStatus | null {
  switch (status) {
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return null;
  }
}

/** Whether the thread's last run ended before it got this message, so that is not how this went. */
function endedBefore({ latestRun }: EnvironmentThreadShell, sentAtMs: number | null): boolean {
  const at = latestRun?.completedAt ?? latestRun?.requestedAt;
  return sentAtMs !== null && at != null && Date.parse(at) < sentAtMs;
}

function statusOf(
  thread: CaptainMessageThread,
  shell: EnvironmentThreadShell | null,
): CaptainMessageThreadStatus | null {
  // A project's own chat does as it sees fit with what others tell it.
  if (thread.sentAtMs !== null && shell?.captain != null) return null;
  const recorded = endedStatus(thread.recordedStatus);
  // Work the captain sent it since is another row's.
  if (!thread.isLatest && (recorded !== null || thread.recordedStatus === null)) return recorded;
  // Its record can arrive before its shell, and before its first run.
  const known = shell !== null && shell.source.status !== "idle" ? shell : null;
  if (
    known !== null &&
    (isSubagentShellActive(known.source) || delegatedChildIsWorking(known.source))
  ) {
    // What a machine last said is old news while it is out of reach.
    return known.connectionPhase === "connected" ? "working" : null;
  }
  const ended =
    known === null || endedBefore(known, thread.sentAtMs) ? null : endedStatus(known.source.status);
  return ended ?? recorded ?? (thread.recordedStatus === null ? null : "working");
}

export function captainMessageThreadView(
  thread: CaptainMessageThread,
  shell: EnvironmentThreadShell | null,
): CaptainMessageThreadView {
  const title = formatSubagentDisplayTitle(shell?.title || thread.title || "");
  return { title: title === "" ? null : title, status: statusOf(thread, shell) };
}

/** The state in words, for the rows that name it and for screen readers. */
export function captainMessageThreadStatusText(
  status: CaptainMessageThreadStatus,
  resolve: M,
): string {
  switch (status) {
    case "working":
      return resolve(msg({ context: "agent status" })`Working`);
    case "done":
      return resolve(msg({ context: "agent status" })`Done`);
    case "failed":
      return resolve(msg({ context: "agent status" })`Failed`);
    case "stopped":
      return resolve(msg({ context: "agent status" })`Stopped`);
  }
}

export function createCaptainMessageThreadAtoms(input: {
  readonly turnItemsAtom: (ref: ScopedThreadRef) => Atom.Atom<ReadonlyArray<Row>>;
  readonly threadOutlineAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadOutline | null>;
  readonly threadStatusAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadStatus>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly runningCaptainAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly serverConfigValueAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<Pick<ServerConfig, "environment"> | null>;
}) {
  const sentElsewhereFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previous: CaptainSentElsewhere = new Set();
    return Atom.make((get) => {
      const captain = get(input.threadShellAtom(ref))?.captain;
      const next = captainSentElsewhereIn(
        get(input.turnItemsAtom(ref)),
        captain,
        ref.environmentId,
        (thread) => {
          const shell = get(input.threadShellAtom(thread));
          return (
            // Not loaded, or gone: it could be its own.
            shell === null ||
            shell.lineage.parentThreadId === ref.threadId ||
            shell.delegatedFrom?.threadId === ref.threadId ||
            get(input.runningCaptainAtom(thread))?.id === ref.threadId
          );
        },
      );
      if (sameData([...previous], [...next])) return previous;
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`captain-sent-elsewhere:${key}`));
  });

  // Starts over whenever nothing shows it, so a chat that opens has no arrivals.
  const threadsFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get): CaptainMessageThreadsState => {
      const previous = Option.getOrUndefined(get.self<CaptainMessageThreadsState>());
      const runs = get(input.threadOutlineAtom(ref))?.projection.runs ?? [];
      // oxlint-disable-next-line effecttsgo/global-date -- atom read functions are synchronous
      const clientMs = Date.now();
      const nowMs = toServerClock(ref.environmentId, clientMs);
      const leftMs = runs.flatMap((run) => {
        const endMs = followUpEndMs(run);
        return endMs !== null && endMs > nowMs ? [endMs - nowMs] : [];
      });
      if (leftMs.length > 0) {
        const nextMs = clientMs + Math.min(...leftMs);
        get.addFinalizer(deadlineStore(nextMs).subscribe(() => get.refreshSelf()));
      }
      return advanceCaptainMessageThreads(
        previous,
        captainMessageThreads(
          get(input.turnItemsAtom(ref)),
          get(input.threadShellAtom(ref))?.captain,
          ref.environmentId,
          runs,
          nowMs,
          canShowCaptainWork(get(input.serverConfigValueAtom(ref.environmentId))),
        ),
        get(input.threadStatusAtom(ref)) === "live",
        clientMs,
      );
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`captain-message-threads:${key}`));
  });

  return {
    /** The messages of a captain that went to chats it does not run. */
    captainSentElsewhereAtom: (ref: ScopedThreadRef) => sentElsewhereFamily(threadKey(ref)),
    /** The threads a captain put to work for each of its messages, and which of them just arrived. */
    captainMessageThreadsAtom: (ref: ScopedThreadRef) => threadsFamily(threadKey(ref)),
  };
}
