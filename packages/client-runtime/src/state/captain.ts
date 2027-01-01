import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  awaitsCaptainReply,
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  isTakenOverThere,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadReference,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import type { PeerLinkName } from "@t3tools/contracts/peerLink";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { captainClosingNotes, captainTurnPart } from "@t3tools/shared/captainReply";
import { withoutHiddenToolCall } from "@t3tools/shared/hiddenToolCall";
import {
  CAPTAIN_ROLE_ITEM_PREFIX,
  htmlRenderFromToolItem,
  MESSAGE_USER_TOOL_NAME,
  sentMessageFromToolItem,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural, type M } from "gt-i18n";

import { resolveUserMessagePresentation } from "../userMessage.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import { linkedParentOf, startedForRef } from "./listedUnder.ts";
import {
  type EnvironmentThreadShell,
  resolveThreadWorkingStartedAt,
  type ThreadRunSummary,
} from "./models.ts";
import type { ThreadPendingUserInput } from "./threadRequests.ts";
import { resolveSubagentMetadata } from "./subagentDisplay.ts";
import { resolveThreadRequest, type ThreadListStatus } from "./threadStatus.ts";
import type { ThreadSubagentOverviewRow } from "./threadSubagents.ts";

/**
 * What a thread's menus offer: true to end the role, false to take it, undefined for neither. A
 * captain can always go back, also after Labs turns the feature off. Labs only gates captains of
 * their own: a Claude Project's coordinator can take the role without it, with `captainForProject`.
 */
export const captainMenuState = (
  thread: Pick<EnvironmentThreadShell, "captain" | "lineage" | "delegatedFrom">,
  captainsEnabled: boolean,
  isProjectCoordinator = false,
): boolean | undefined =>
  thread.captain
    ? true
    : (captainsEnabled || isProjectCoordinator) &&
        isListedThreadLineage(thread.lineage) &&
        thread.delegatedFrom == null
      ? false
      : undefined;

export type ListedCaptain = Pick<EnvironmentThreadShell, "environmentId" | "id" | "title">;

type MovableThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "captain"
  | "lineage"
  | "delegatedFrom"
  | "workflowRun"
  | "handoff"
  | "archivedAt"
>;

/** The other environments where each environment's captains can take over threads. */
export type CaptainReach = ReadonlyMap<EnvironmentId, ReadonlySet<EnvironmentId>>;
const NO_REACH: CaptainReach = new Map();

/** What the links of the environments that have captains say. Read once two environments are listed. */
export function createCaptainReachAtom(input: {
  readonly listedCaptainsAtom: Atom.Atom<ReadonlyArray<ListedCaptain>>;
  readonly linkNamesAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<{ readonly links: ReadonlyArray<PeerLinkName> }, unknown>>;
}): Atom.Atom<CaptainReach> {
  return Atom.make((get): CaptainReach => {
    const environmentIds = new Set(
      get(input.listedCaptainsAtom).map(({ environmentId }) => environmentId),
    );
    const reach = new Map<EnvironmentId, ReadonlySet<EnvironmentId>>();
    for (const environmentId of environmentIds) {
      const links = Option.getOrUndefined(
        AsyncResult.value(get(input.linkNamesAtom(environmentId))),
      )?.links;
      const there = (links ?? []).filter(({ takesOverThreads }) => takesOverThreads === true);
      if (there.length > 0) {
        reach.set(environmentId, new Set(there.map((link) => link.environmentId)));
      }
    }
    return reach.size === 0 ? NO_REACH : reach;
  }).pipe(Atom.withLabel("captain-reach"));
}

/** The move of `thread` to `captain`, which can run in another environment. */
export const moveTo = (
  captain: ListedCaptain,
  thread: Pick<EnvironmentThreadShell, "environmentId">,
): CaptainMove => ({
  to: captain.id,
  ...(captain.environmentId === thread.environmentId
    ? {}
    : { linkedCaptain: { environmentId: captain.environmentId, title: captain.title } }),
});

/**
 * The captains that can take over all of these threads. The server checks the same rules. Captains
 * among the threads stay where they are: the open thread joins a selection, and it can be one.
 */
export function captainsFor(
  threads: ReadonlyArray<MovableThread>,
  captains: ReadonlyArray<ListedCaptain>,
  reach: CaptainReach = NO_REACH,
): ReadonlyArray<ListedCaptain> {
  const moving = threads.filter((thread) => thread.captain == null);
  const [first] = moving;
  const movable = moving.every(
    (thread) =>
      thread.environmentId === first?.environmentId &&
      isListedThreadLineage(thread.lineage) &&
      thread.delegatedFrom == null &&
      thread.workflowRun == null &&
      thread.handoff == null &&
      thread.archivedAt === null,
  );
  return first !== undefined && movable
    ? captains.filter(
        ({ environmentId }) =>
          environmentId === first.environmentId ||
          reach.get(environmentId)?.has(first.environmentId) === true,
      )
    : [];
}

/**
 * The menu entry that moves threads to a captain, null with none to move to. With one captain the
 * entry names it and is the move.
 */
export function captainMoveMenu(captains: ReadonlyArray<ListedCaptain>, resolve: M) {
  const choices = captains.map(({ id, title }) => ({ id: `captain:${id}` as const, title }));
  const [first] = choices;
  if (first === undefined) return null;
  const single = choices.length === 1;
  return {
    id: single ? first.id : ("captains" as const),
    title: single
      ? resolve(msg`Move to ${{ captain: captains[0]!.title }}`)
      : resolve(msg("Move to captain")),
    choices: single ? [] : choices,
  };
}

/** The captain a menu entry of `captainMoveMenu` names. It can be gone since the menu opened. */
export const captainOfMenu = (action: string, captains: ReadonlyArray<ListedCaptain>) =>
  captains.find(({ id }) => action === `captain:${id}`);

const ANY_ENVIRONMENT = "" as EnvironmentId;

/** Whether this captain can give the thread back: one it runs itself, not one of a thread it runs. */
export const canRemoveFromCaptain = (
  thread: Pick<
    OrchestrationV2ThreadShell,
    "lineage" | "creationSource" | "delegatedFrom" | "startedFor" | "captain"
  >,
  captainThreadId: ThreadId,
): boolean =>
  startedForRef(ANY_ENVIRONMENT, thread)?.threadId === captainThreadId ||
  (isTakenOverThere(thread) && thread.delegatedFrom?.threadId === captainThreadId) ||
  (thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId === captainThreadId &&
    thread.lineage.workflowStep !== true &&
    !isProviderNativeSubagentThread(thread));

/** The thread of this row that its captain can give back, where it runs. Null for any other row. */
export const removableFromCaptain = (
  row: Pick<ThreadSubagentOverviewRow, "childShell" | "linkedShell">,
  captain: ScopedThreadRef,
): ScopedThreadRef | null =>
  row.linkedShell !== null
    ? { environmentId: row.linkedShell.environmentId, threadId: row.linkedShell.id }
    : row.childShell !== null && canRemoveFromCaptain(row.childShell, captain.threadId)
      ? { environmentId: captain.environmentId, threadId: row.childShell.id }
      : null;

/**
 * A thread another one lists without a record of it: one in a linked environment that a captain
 * took over, or one an agent or a schedule started for that chat. With its environment's name.
 */
export interface TakenOverThere {
  readonly thread: EnvironmentThreadShell;
  readonly label: string;
  /** In the environment of the thread that lists it. */
  readonly here?: true;
}

export type CaptainMove =
  | {
      readonly to: ThreadId;
      /** Where the captain runs, when the thread runs in another environment. */
      readonly linkedCaptain?: { readonly environmentId: EnvironmentId; readonly title: string };
    }
  | {
      readonly from: ThreadId;
      /** The chat that listed the thread before, and lists it again. */
      readonly listUnder?: OrchestrationV2ThreadReference;
    }
  /** Only lists the thread there. That chat does not run it. */
  | { readonly listUnder: OrchestrationV2ThreadReference };

/** What undoes this move of a thread, read before it moves. */
export const undoCaptainMove = (
  move: CaptainMove,
  thread:
    | (Pick<EnvironmentThreadShell, "delegatedFrom"> &
        Partial<Pick<EnvironmentThreadShell, "startedFor">>)
    | null
    | undefined,
): CaptainMove => {
  const listUnder = thread?.startedFor ?? undefined;
  if ("to" in move) return { from: move.to, ...(listUnder === undefined ? {} : { listUnder }) };
  if (!("from" in move)) return { from: move.listUnder.threadId };
  const from = thread?.delegatedFrom;
  if (from == null && listUnder?.threadId === move.from) return { listUnder };
  return from != null && isTakenOverThere({ delegatedFrom: from })
    ? { to: move.from, linkedCaptain: { environmentId: from.environmentId, title: from.title } }
    : { to: move.from };
};

type Row = OrchestrationV2ProjectedTurnItem;

/** Cards only the user can answer, failures, and the user's own Stop: T3 shows these, not the captain. */
const SHOWN_TYPES: ReadonlySet<Row["item"]["type"]> = new Set([
  "error",
  "feedback_request",
  "handoff_request",
  "link_request",
  "run_interrupt_request",
  "secret_request",
]);

/** Whether another thread's agent wrote this message. T3 Code's own prompts are not messages. */
function isAgentMessage(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "user_message" &&
    resolveUserMessagePresentation({ ...item, role: "user", id: item.messageId }).attribution ===
      "agent"
  );
}

/** The calls with which a captain wrote to chats it does not run. */
export type CaptainSentElsewhere = ReadonlySet<OrchestrationV2TurnItem["id"]>;

const NONE_SENT_ELSEWHERE: CaptainSentElsewhere = new Set();

function isShownByCaptain({ item }: Row): boolean {
  switch (item.type) {
    case "user_message":
      return item.createdBy === "user" || isAgentMessage(item);
    case "dynamic_tool":
      return (
        item.status === "completed" &&
        (sentMessageFromToolItem(item) !== undefined || htmlRenderFromToolItem(item) !== undefined)
      );
    case "user_input_request":
      // An answered one is repeated in the user's reply.
      return item.responseMode === "message" && item.questionAnswer === undefined;
    case "system_notice":
      // A move that was undone before the captain heard of it leaves a cancelled marker.
      return item.id.startsWith(CAPTAIN_ROLE_ITEM_PREFIX) && item.status !== "cancelled";
    // A lost session is handed to the same model again, which changes nothing for the user.
    case "handoff":
      return (
        item.fromProviderInstanceIds.some((id) => id !== item.toProviderInstanceId) ||
        item.fromModelSelections?.some(({ model }) => model !== item.toModel) === true
      );
    default:
      return SHOWN_TYPES.has(item.type);
  }
}

/** Whether a server leaves out of its steps what no one may read, so a captain's can show. */
export const canShowCaptainWork = (
  config: Pick<ServerConfig, "environment"> | null | undefined,
): boolean => config?.environment.capabilities.hiddenStepContent === true;

export interface CaptainTurns {
  /** See `canShowCaptainWork`. Without it the chat has messages only. */
  readonly showWork?: boolean | undefined;
  readonly runs?: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">> | undefined;
  /** The run at work. Its reply can show from the end of its turn, before the run itself is over. */
  readonly latestRun?: Pick<ThreadRunSummary, "runId" | "turnEnded"> | null | undefined;
  readonly sentElsewhere?: CaptainSentElsewhere | undefined;
}

// Feeds reuse their last build while they get the same array, so the same rows give the same one.
const selected = new WeakMap<
  ReadonlyArray<Row>,
  {
    readonly promotedAt: string;
    readonly showWork: boolean;
    readonly sentElsewhere: CaptainSentElsewhere;
    readonly runs: CaptainTurns["runs"];
    readonly unfinished: string;
    readonly endedRunId: RunId | null;
    readonly shown: ReadonlyArray<Row>;
  }
>();

const questionTexts = new WeakMap<Row, Row>();

/**
 * Captains ask in their messages. A question an older server stored beside one reads as another
 * message; the user's next message settles it, as it does any question asked in words.
 */
function asMessage(row: Row): Row {
  const { item } = row;
  if (item.type !== "user_input_request") return row;
  const cached = questionTexts.get(row);
  if (cached !== undefined) return cached;
  const text = item.questions
    .map(({ question, options }) =>
      [question, options.map(({ label }) => `- ${label}`).join("\n")].filter(Boolean).join("\n\n"),
    )
    .join("\n\n");
  const { requestId: _request, questions: _questions, type: _type, ...base } = item;
  const message: Row = {
    ...row,
    item: {
      ...base,
      status: "completed",
      type: "dynamic_tool",
      toolName: MESSAGE_USER_TOOL_NAME,
      input: {},
      output: { sentMessage: text },
    },
  };
  questionTexts.set(row, message);
  return message;
}

const WORK_TYPES: ReadonlySet<Row["item"]["type"]> = new Set([
  "assistant_message",
  "command_execution",
  "dynamic_tool",
  "file_change",
  "file_search",
  "reasoning",
  "web_search",
]);

const foldedNotes = new WeakMap<Row, Row>();

/** A note that is no reply reads as a thought, so feeds fold it with the work around it. */
function asFoldedNote(row: Row): Row {
  const { item } = row;
  if (item.type !== "assistant_message") return row;
  const cached = foldedNotes.get(row);
  if (cached !== undefined) return cached;
  const {
    messageId: _messageId,
    phase: _phase,
    delivery: _delivery,
    attachments: _attachments,
    mediaSizes: _mediaSizes,
    textOmitted: _textOmitted,
    ...base
  } = item;
  const note: Row = { ...row, item: { ...base, type: "reasoning" } };
  foldedNotes.set(row, note);
  return note;
}

const filteredSteps = new WeakMap<Row, Row>();

/** A device can still hold steps it got before the server left secrets out. */
function asFilteredStep(row: Row): Row {
  if (row.item.type !== "dynamic_tool") return row;
  const cached = filteredSteps.get(row);
  if (cached !== undefined) return cached;
  const item = withoutHiddenToolCall(row.item);
  const step = item === row.item ? row : { ...row, item };
  filteredSteps.set(row, step);
  return step;
}

/**
 * What a captain's user sees: all from before the promotion, then every message to or from the
 * user and other agents. Such a turn, once finished, also has its work, for feeds to fold, and
 * ends in the captain's closing note if it got the user no message.
 */
export function selectCaptainConversation(
  rows: ReadonlyArray<Row>,
  captain: ThreadCaptain | null | undefined,
  { showWork = false, runs, latestRun, sentElsewhere = NONE_SENT_ELSEWHERE }: CaptainTurns = {},
): ReadonlyArray<Row> {
  if (captain == null) return rows;
  const { promotedAt } = captain;
  const endedRunId = latestRun?.turnEnded === true ? latestRun.runId : null;
  const previous = selected.get(rows);
  const current =
    previous?.promotedAt === promotedAt &&
    previous.showWork === showWork &&
    previous.sentElsewhere === sentElsewhere &&
    previous.endedRunId === endedRunId
      ? previous
      : undefined;
  if (current !== undefined && current.runs === runs) return current.shown;
  const unfinished = new Set<string>(
    (runs ?? []).flatMap(({ id, status }) => (status === "completed" ? [] : [id])),
  );
  const unfinishedKey = [...unfinished].join("\n");
  if (current?.unfinished === unfinishedKey) {
    selected.set(rows, { ...current, runs });
    return current.shown;
  }
  const promotedAtMs = Date.parse(promotedAt);
  const kept = new Set<Row>();
  const ended: OrchestrationV2TurnItem[] = [];
  // Turns whose work shows. What a running, stopped or failed one did stays hidden.
  const openRuns = new Set<string>();
  for (const row of rows) {
    const { item } = row;
    if (DateTime.toEpochMillis(item.startedAt ?? item.updatedAt) < promotedAtMs) {
      kept.add(row);
      continue;
    }
    if (isShownByCaptain(row) || (!showWork && sentElsewhere.has(item.id))) kept.add(row);
    if (!showWork || item.runId === null) continue;
    const isOver = !unfinished.has(item.runId);
    if (isOver || item.runId === endedRunId) ended.push(item);
    if (!isOver) continue;
    if (sentElsewhere.has(item.id)) openRuns.add(item.runId);
    const part = captainTurnPart(item);
    if (part !== null && part !== "note") openRuns.add(item.runId);
  }
  const replies = captainClosingNotes(ended);
  const shown = rows.flatMap((row) => {
    const { item } = row;
    if (kept.has(row)) return [asMessage(row)];
    if (replies.has(item)) return [row];
    if (item.runId === null || !openRuns.has(item.runId) || !WORK_TYPES.has(item.type)) return [];
    if (item.type !== "assistant_message") return [asFilteredStep(row)];
    return item.text.trim() === "" ? [] : [asFoldedNote(row)];
  });
  selected.set(rows, {
    promotedAt,
    showWork,
    sentElsewhere,
    runs,
    unfinished: unfinishedKey,
    endedRunId,
    shown,
  });
  return shown;
}

/**
 * Whether the user's last message still has no answer below it. One from before the promotion
 * was not the captain's to answer, so the marker of a role change ends the search too. Schedules
 * and commands such as /compact want no answer.
 */
function awaitsReply(shown: ReadonlyArray<Row>): boolean {
  const last = shown.findLast(
    ({ item }) =>
      (item.type === "user_message" && awaitsCaptainReply(item)) ||
      (item.type === "dynamic_tool" && sentMessageFromToolItem(item) !== undefined) ||
      (item.type === "system_notice" && item.captainThread === undefined),
  );
  return last?.item.type === "user_message";
}

/** Whether the captain's turn ended without an answer to the user: its hidden work may say why. */
export const captainStoppedUnanswered = (shown: ReadonlyArray<Row>, working: boolean): boolean =>
  !working && awaitsReply(shown);

export const CAPTAIN_UNANSWERED_MESSAGE = msg("The captain stopped without answering.");

/** The questions of a captain that take its composer's place: those its turn waits for. */
export const composerQuestions = <Question extends ThreadPendingUserInput>(
  questions: ReadonlyArray<Question>,
): Question[] => questions.filter((question) => question.responseMode !== "message");

/** The captain that runs a thread, directly or through one of its threads. Null for other threads. */
export function createRunningCaptainAtom(input: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
}) {
  const family = Atom.family((key: string) =>
    Atom.make((get) => {
      const seen = new Set<string>();
      let ref = parseThreadKey(key);
      while (!seen.has(threadKey(ref))) {
        seen.add(threadKey(ref));
        const thread = get(input.threadShellAtom(ref));
        if (thread === null) return null;
        const { lineage, environmentId } = thread;
        const threadId = lineage.parentThreadId;
        const parent =
          linkedParentOf(environmentId, thread) ??
          (lineage.relationshipToParent === "subagent" && threadId !== null
            ? { environmentId, threadId }
            : null);
        if (parent === null) return null;
        // The top of the tree still answers when a thread between it and this one is gone.
        for (const up of [parent, { environmentId, threadId: lineage.rootThreadId }]) {
          const shell = get(input.threadShellAtom(up));
          if (shell?.captain) return shell;
        }
        ref = parent;
      }
      return null;
    }).pipe(Atom.withLabel(`running-captain:${key}`)),
  );
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

/** The key of the thread a row stands for, which may run in a linked environment. */
export function captainRowThreadKey(
  row: Pick<ThreadSubagentOverviewRow, "childThreadId" | "subagent" | "rawSubagent">,
  environmentId: EnvironmentId,
): string | null {
  if (row.childThreadId !== null) {
    return threadKey({ environmentId, threadId: row.childThreadId });
  }
  const remote = (row.rawSubagent ?? row.subagent)?.remoteChild;
  return remote === undefined
    ? null
    : threadKey({ environmentId: remote.environmentId, threadId: remote.threadId });
}

/** What a captain's threads do, in the same words in the sidebar and the thread list. */
export const captainCountText = (
  { runningSubagentCount }: Pick<EnvironmentThreadShell, "runningSubagentCount">,
  resolve: M,
): string | null => {
  const count = runningSubagentCount ?? 0;
  return count === 0
    ? null
    : resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} thread working`, other: part`${{ count }} threads working` },
        )}`,
      );
};

/** A thread a captain has at work. */
export interface CaptainWorker extends ScopedThreadRef {
  readonly since: string | null;
}

export interface CaptainWork {
  /** When the oldest of its threads at work started. */
  readonly since: string | null;
  readonly any: boolean;
}

/** What a captain's row says of its threads at work. */
export function captainWork(workers: ReadonlyArray<CaptainWorker>): CaptainWork {
  const starts = workers.flatMap(({ since }) => (since === null ? [] : [since])).sort();
  return { since: starts[0] ?? null, any: workers.length > 0 };
}

/** A project's row says what its chat does. What the chat asks the user is in Notifications alone. */
export const projectRowStatus = (status: ThreadListStatus): ThreadListStatus =>
  status === "input" || status === "approval" || status === "action" ? "ready" : status;

/**
 * A captain between turns still works through its threads, so its row reads Working. Its next turn
 * counts from the user's request, so the time between turns does too.
 */
export function captainRowStatus(
  status: ThreadListStatus,
  captain: Pick<EnvironmentThreadShell, "latestRun" | "latestUserMessageAt" | "runtime">,
  work: CaptainWork,
): { readonly status: ThreadListStatus; readonly workingSince: string | null } {
  const own = status === "working" || status === "preparing";
  if (!own && !(work.any && (status === "waiting" || status === "ready"))) {
    return { status, workingSince: null };
  }
  const turnEnd = captain.latestRun?.completedAt;
  // Work that began after the captain's last turn is not from that request.
  const requested =
    turnEnd != null && work.since !== null && work.since <= turnEnd
      ? captain.latestUserMessageAt
      : null;
  const starts = [own ? resolveThreadWorkingStartedAt(captain) : requested, work.since];
  const [workingSince = null] = starts.filter((start) => start !== null).sort();
  return { status: own ? status : "working", workingSince };
}

export interface CaptainLineReasons {
  /** The captain or a thread under it is in a turn (`captainIsRunningAtom`). */
  readonly running: boolean;
  /** Its last turn ended after the user last had the chat open. */
  readonly unread: boolean;
}

/**
 * The line under a captain's title: its own words, else what its threads are doing. It shows only
 * while something runs, its chat asks, or something came in since the user last looked, so that
 * words a captain forgot do not linger.
 */
export function captainRowLine(
  captain: Pick<EnvironmentThreadShell, "captain" | "runningSubagentCount"> &
    Parameters<typeof resolveThreadRequest>[0],
  { running, unread }: CaptainLineReasons,
  resolve: M,
): { readonly text: string; readonly working: number } | null {
  if (!captain.captain) return null;
  const { status } = captain.captain;
  const asks = resolveThreadRequest(captain) !== null;
  if (!running && !asks && !(unread && status !== undefined)) return null;
  if (status !== undefined) return { text: status, working: captain.runningSubagentCount ?? 0 };
  const text = captainCountText(captain, resolve);
  return text === null ? null : { text, working: 0 };
}

export const CAPTAIN_THREAD_GROUPS = ["working", "waiting", "failed", "done", "stopped"] as const;
export type CaptainThreadGroup = (typeof CAPTAIN_THREAD_GROUPS)[number];

function captainThreadGroup(row: ThreadSubagentOverviewRow): CaptainThreadGroup {
  // The captain recovers from a failure, so it is not the user's to settle.
  if (row.status === "failed") return "failed";
  if (row.status === "pending" || row.status === "waiting") return "waiting";
  if (row.active) return "working";
  return row.status === "completed" ? "done" : "stopped";
}

/** Sorts a captain's threads by what the user should know about them first. */
export function groupCaptainThreads(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
): ReadonlyMap<CaptainThreadGroup, ReadonlyArray<ThreadSubagentOverviewRow>> {
  const groups = new Map<CaptainThreadGroup, ThreadSubagentOverviewRow[]>();
  for (const group of CAPTAIN_THREAD_GROUPS) groups.set(group, []);
  for (const row of rows) groups.get(captainThreadGroup(row))!.push(row);
  return groups;
}

/** The same rows in the order of the groups, each still above the rows of its own threads. */
export function orderCaptainRows(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
): ReadonlyArray<ThreadSubagentOverviewRow> {
  const trees: { readonly rows: ThreadSubagentOverviewRow[]; rank: number }[] = [];
  for (const row of rows) {
    const rank = CAPTAIN_THREAD_GROUPS.indexOf(captainThreadGroup(row));
    const tree = trees.at(-1);
    if (row.depth === 0 || tree === undefined) {
      trees.push({ rows: [row], rank });
      continue;
    }
    tree.rows.push(row);
    tree.rank = Math.min(tree.rank, rank);
  }
  return trees.sort((a, b) => a.rank - b.rank).flatMap((tree) => tree.rows);
}

export interface CaptainThreadModel {
  readonly label: string;
  /** Undefined while its machine's providers are unknown. */
  readonly provider: ServerProvider | undefined;
}

/** The model a captain's thread runs on, by the name its picker has. */
export function captainThreadModel(
  row: Pick<ThreadSubagentOverviewRow, "childShell" | "subagent" | "rawSubagent">,
  providersOf: (
    remoteEnvironmentId: EnvironmentId | undefined,
  ) => ReadonlyArray<ServerProvider> | undefined,
  resolve: M,
): CaptainThreadModel | null {
  const { childShell, subagent } = row;
  const selection = childShell?.modelSelection ?? subagent?.modelSelection;
  const instanceId = selection?.instanceId ?? subagent?.providerInstanceId;
  const provider = providersOf((row.rawSubagent ?? subagent)?.remoteChild?.environmentId)?.find(
    (candidate) => candidate.instanceId === instanceId,
  );
  const { modelLabel, modelSlug } = resolveSubagentMetadata(
    { model: selection?.model ?? subagent?.model ?? null, provider },
    resolve,
  );
  return modelSlug === null ? null : { label: modelLabel, provider };
}

/** The model all of a captain's threads run on, to name once instead of on every row. */
export function sharedCaptainModel(
  models: ReadonlyArray<CaptainThreadModel | null>,
): CaptainThreadModel | null {
  const [first = null] = models;
  if (first === null) return null;
  return models.every(
    (model) => model?.label === first.label && model.provider?.driver === first.provider?.driver,
  )
    ? first
    : null;
}
