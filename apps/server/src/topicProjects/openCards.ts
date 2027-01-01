import { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { NotificationCard, NotificationWait } from "@t3tools/contracts/chatNotification";
import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts/workflow";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { asksCaller, callersOf, questionWakeId } from "../orchestration-v2/workerQuestion.ts";
import type { Workflows } from "../workflows/Workflows.ts";
import { CARD_ITEM_TYPES, cardOf, type CardState, stateOf } from "./chatNotifications.ts";
import { standsOpen, isShown, type WorkDoneState } from "./workDone.ts";

/** How long the agent that a thread works for has to deal with a step outside of T3 Code. */
const FIRST_GO_MS = 5 * 60_000;
/** An agent that did not even get to a worker's question by then may be stuck itself. */
const CALLER_BUSY_MS = 60 * 60_000;
/** A question no agent took up, of a worker that rests since, is over by then. */
const LEFTOVER_MS = 7 * 24 * 60 * 60_000;

const msOf = (at: DateTime.Utc | null | undefined) =>
  at == null ? undefined : DateTime.toEpochMillis(at);

/** From when on the user gets what waits in a thread since `at`, which works for another agent. */
const firstGoUntil = (
  shell: Pick<OrchestrationV2ThreadShell, "delegatedFrom">,
  at: number,
  /** The agent it works for is there. One on another machine may be. */
  hasParent: boolean,
) => (hasParent || shell.delegatedFrom != null ? at + FIRST_GO_MS : at);

/** From when on a chat's card waits, for the user or for the agent the chat works for. */
const askedAtOf = (shell: OrchestrationV2ThreadShell): number | undefined => {
  const request = shell.pendingRuntimeRequest;
  if (request === null || shell.archivedAt !== null || shell.deletedAt !== null) return undefined;
  return request.kind === "auth_refresh" ? undefined : DateTime.toEpochMillis(request.createdAt);
};

/** Whether another agent hears a chat's card first. What only the user can give is never for one. */
const isForCaller = (shell: OrchestrationV2ThreadShell) => {
  const request = shell.pendingRuntimeRequest;
  return request?.kind === "user_input" && request.userOnly !== true && asksCaller(shell);
};

const isActive = ({ activityRunStatus }: OrchestrationV2ThreadShell) => activityRunStatus != null;

/**
 * From when on the question of a worker is the user's, or undefined when it is not. Its caller
 * passes it on by leaving it open: once the turn that brought it there is over, it was up to them.
 */
const passedOnAt = Effect.fnUntraced(function* (
  threads: Pick<ThreadManagementService["Service"], "getThreadRecords">,
  shell: OrchestrationV2ThreadShell,
  /** Best first, with those that are gone. */
  callerIds: ReadonlyArray<ThreadId>,
  callers: ReadonlyArray<OrchestrationV2ThreadShell>,
  now: number,
) {
  const request = shell.pendingRuntimeRequest;
  const askedAt = askedAtOf(shell);
  if (request === null || askedAt === undefined) return undefined;
  const latest = askedAt + CALLER_BUSY_MS;
  const isLeftover = !isActive(shell) && askedAt < now - LEFTOVER_MS;
  // Its caller there has the report of a finished turn. One cut short by a restart has none.
  if (shell.delegatedFrom != null) {
    return isLeftover || shell.status === "completed" ? undefined : latest;
  }
  const [caller] = callers;
  // The work it belonged to was put away together with its question.
  if (!isActive(shell) && caller?.settledOverride === "settled") return undefined;
  const told = yield* Effect.forEach(callerIds, (threadId) => {
    const wakeId = questionWakeId(threadId, request.id);
    return threads
      .getThreadRecords(threadId, ["messages", "runs"], {
        messageIds: [wakeId],
        runForMessageId: wakeId,
      })
      .pipe(
        Effect.map(({ messages, runs: [run] }) =>
          // One withdrawn from the queue told nobody.
          messages.length === 0 || (run?.status === "cancelled" && run.startedAt === null)
            ? []
            : [{ threadId, endedAt: msOf(run?.completedAt) }],
        ),
        Effect.orElseSucceed(() => []),
      );
  }).pipe(Effect.map((all) => all.flat()));
  const endedAt = told.flatMap((one) => one.endedAt ?? []);
  // Also by one that is gone now, or the user would lose sight of what they were asked.
  if (endedAt.length > 0) return Math.min(...endedAt, latest);
  if (isLeftover) return undefined;
  if (caller === undefined) return askedAt;
  if (told.some(({ threadId }) => threadId === caller.id)) return latest;
  // It started the worker in the turn it is still in, and hears of the question when that ends.
  const requestedAt = msOf(caller.latestRunRequestedAt);
  const isSameTurn =
    caller.id === shell.lineage.parentThreadId &&
    requestedAt !== undefined &&
    requestedAt <= askedAt;
  if (isSameTurn && isActive(caller)) return latest;
  const from = isSameTurn ? Math.max(askedAt, msOf(caller.latestRunCompletedAt) ?? 0) : askedAt;
  return Math.min(from + FIRST_GO_MS, latest);
});

const wordSet = (words: string) => new Set(words.split(" "));
/** Words that name nothing. Any other counts, however short: `AWS` is all that tells it from `GCP`. */
const FILLER = wordSet(
  "a an the to in into on of at for from and or is are be it its this that your you my me with have please wait waits waiting until then when once before after user need needs",
);
/** Words of a step that do not say which one it is. */
const ANY_STEP = wordSet(
  "sign signin login log account password code approve approval confirm finish open step browser",
);
const wordsOf = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word !== "" && !FILLER.has(word)),
  );
/** Whether a text names just what an action does. Rather two rows about one thing than one too few. */
const saysAll = (action: string, text: string) => {
  const [asked, said] = [[...wordsOf(action)], wordsOf(text)];
  return asked.some((word) => !ANY_STEP.has(word)) && asked.every((word) => said.has(word));
};

const waitOf = (
  id: string,
  fields: Pick<NotificationWait, "kind" | "threadId" | "text" | "updatedAt"> &
    Partial<Pick<NotificationWait, "title" | "itemId" | "run" | "needs">>,
  states: ReadonlyArray<CardState>,
): NotificationWait => ({
  requestId: RuntimeRequestId.make(id),
  itemId: null,
  ...fields,
  ...stateOf(states, id),
});

/** Each thing the user does outside of T3 Code, for which an agent of this chat waits. */
const actionsOf = (
  shell: OrchestrationV2ThreadShell,
  states: ReadonlyArray<CardState>,
): ReadonlyArray<NotificationWait> =>
  shell.archivedAt !== null || shell.deletedAt !== null
    ? []
    : (shell.pendingBackgroundTasks ?? []).flatMap((task) => {
        if (task.needsUserAction !== true) return [];
        const updatedAt = task.needsUserActionAt ?? DateTime.formatIso(shell.updatedAt);
        return [
          waitOf(
            `action:${shell.id}:${task.taskId}:${task.needsUserActionAt ?? ""}`,
            {
              kind: "action",
              threadId: shell.id,
              text: task.description ?? "",
              updatedAt,
              ...("itemId" in task && task.itemId !== undefined ? { itemId: task.itemId } : {}),
            },
            states,
          ),
        ];
      });

/** A turn that ended because something was not allowed, until the user was in the chat. */
const blockedOf = (shell: OrchestrationV2ThreadShell, states: ReadonlyArray<CardState>) => {
  const endedAt = shell.latestRunCompletedAt;
  if (shell.latestRunPermissionDenied !== true || endedAt == null || isDelegatedAppThread(shell)) {
    return undefined;
  }
  if (shell.archivedAt !== null || shell.deletedAt !== null) return undefined;
  if ((msOf(shell.lastVisitedAt) ?? 0) >= DateTime.toEpochMillis(endedAt)) return undefined;
  return waitOf(
    `blocked:${shell.id}:${shell.latestRunId ?? ""}`,
    { kind: "blocked", threadId: shell.id, text: "", updatedAt: DateTime.formatIso(endedAt) },
    states,
  );
};

const runThread = (runId: string) => ThreadId.make(`workflow:${runId}`);
const titleOfQuestion = ({ request, name }: WorkflowQuestion) => {
  const title =
    typeof request === "object" && request !== null && "title" in request ? request.title : null;
  return typeof title === "string" && title.trim() !== "" ? title.trim() : name;
};

const questionWait = (
  question: WorkflowQuestion,
  run: Pick<WorkflowRun, "title"> | undefined,
  states: ReadonlyArray<CardState>,
) =>
  waitOf(
    `workflow:${question.runId}:${question.name}:${question.askedAt}`,
    {
      kind: "workflow",
      needs: "reply",
      threadId: runThread(question.runId),
      title: titleOfQuestion(question),
      text: titleOfQuestion(question),
      updatedAt: question.askedAt,
      run: { id: question.runId, title: run?.title ?? question.name },
    },
    states,
  );

const pausedWait = (run: WorkflowRun, states: ReadonlyArray<CardState>) =>
  waitOf(
    `workflow:${run.runId}:paused:${run.updatedAt}`,
    {
      kind: "workflow",
      threadId: runThread(run.runId),
      text: run.detail ?? "",
      updatedAt: run.updatedAt,
      run: { id: run.runId, title: run.title },
    },
    states,
  );

export interface OpenCards {
  readonly cards: ReadonlyArray<NotificationCard>;
  readonly waits: ReadonlyArray<NotificationWait>;
  /** The chats of all of these. */
  readonly shells: ReadonlyArray<OrchestrationV2ThreadShell>;
  /** The ids of all of these, and of what is not for the user yet or stands elsewhere. */
  readonly pending: ReadonlySet<string>;
  /** When the next question goes to the user, because the agent it was for left it lying. */
  readonly nextAt?: string;
}

/**
 * Everything of T3 Code itself that waits for the user now, in any chat and in workflows. It is in
 * Notifications and alerts their phone, and there is no other place that says so.
 */
export const readOpenCards = Effect.fn("Notifications.readOpenCards")(function* (
  threads: Pick<ThreadManagementService["Service"], "getShellSnapshot" | "getThreadRecords">,
  workflows: Pick<Workflows["Service"], "questions" | "list" | "get">,
  input: {
    readonly states: ReadonlyArray<CardState>;
    /** Whose captain hears of a worker's question when the agent that started it is gone. */
    readonly projects: Parameters<typeof callersOf>[1];
    /** What agents sent, by which a chat can already say what it waits for. */
    readonly sent: ReadonlyArray<WorkDoneState>;
    readonly now: string;
    /** Reads what the cards say, which a phone's alert leaves out. */
    readonly withText: boolean;
  },
) {
  const { states } = input;
  const now = Date.parse(input.now);
  // A question can outlive the turn that asked it, so running ones alone are not enough.
  const { threads: shells } = yield* threads.getShellSnapshot({ unsettledOnly: true });
  const byId = new Map(shells.map((shell) => [shell.id, shell]));
  const parentIds = shells.flatMap((shell) =>
    shell.pendingRuntimeRequest === null && (shell.pendingBackgroundTasks ?? []).length === 0
      ? []
      : callersOf(shell, input.projects).filter((threadId) => !byId.has(threadId)),
  );
  if (parentIds.length > 0) {
    const { threads: parents } = yield* threads.getShellSnapshot({ threadIds: parentIds });
    for (const parent of parents) byId.set(parent.id, parent);
  }
  const hasParent = ({ lineage }: OrchestrationV2ThreadShell) =>
    lineage.parentThreadId !== null && byId.has(lineage.parentThreadId);
  let nextAt: number | undefined;
  const isDue = (from: number | undefined) => {
    if (from !== undefined && from > now) nextAt = Math.min(nextAt ?? from, from);
    return from !== undefined && from <= now;
  };
  const isThere = (shell: OrchestrationV2ThreadShell | undefined) =>
    shell !== undefined && shell.archivedAt === null && shell.deletedAt === null ? [shell] : [];
  const waiting = yield* Effect.filter(shells, (shell) => {
    if (!isForCaller(shell)) return Effect.succeed(isDue(askedAtOf(shell)));
    const callerIds = callersOf(shell, input.projects);
    const callers = callerIds.flatMap((threadId) => isThere(byId.get(threadId)));
    return passedOnAt(threads, shell, callerIds, callers, now).pipe(Effect.map(isDue));
  });
  const cards = yield* Effect.forEach(
    waiting,
    (shell) =>
      (input.withText
        ? threads
            .getThreadRecords(shell.id, ["turnItems"], { turnItemTypes: CARD_ITEM_TYPES })
            .pipe(
              Effect.map(({ turnItems }) => turnItems),
              Effect.orElseSucceed(() => []),
            )
        : Effect.succeed([])
      ).pipe(Effect.map((items) => cardOf(shell, items, states))),
    { concurrency: 4 },
  );
  const withCard = new Set(waiting.map(({ id }) => id));
  const actions = shells.flatMap((shell) =>
    actionsOf(shell, states).map((action) => ({ shell, action })),
  );
  const blocked = shells.flatMap((shell) => blockedOf(shell, states) ?? []);
  const isVisible = ({ settledAt, snoozed }: Pick<CardState, "settledAt" | "snoozed">) =>
    settledAt === undefined && (snoozed === undefined || snoozed.until <= input.now);
  /** The actions that a row the user can see asks for, from their agent or the one it works for. */
  const told = new Set(
    input.sent.flatMap(({ entries }) =>
      entries.flatMap((entry) => {
        if (!isShown(entry) || !isVisible(entry) || !standsOpen(entry, input.now)) return [];
        const text = `${entry.title ?? ""} ${entry.opening}`;
        const meant = actions.filter(
          ({ shell: { id, lineage }, action }) =>
            [id, lineage.parentThreadId, lineage.rootThreadId].includes(entry.threadId) &&
            saysAll(action.text, text),
        );
        // One that could mean several says of none that it is the one.
        return meant.length === 1 ? meant.map(({ action }) => action.requestId) : [];
      }),
    ),
  );
  const openActions = actions.filter(({ shell, action }) => {
    const at = Date.parse(action.updatedAt);
    const from = isDelegatedAppThread(shell) ? firstGoUntil(shell, at, hasParent(shell)) : at;
    return isDue(from) && !told.has(action.requestId);
  });
  const shown = [
    ...cards.flatMap((card) => card ?? []),
    ...openActions.map(({ action }) => action),
  ];
  // That one leads to the same chat, and being there is all it takes.
  const withRow = new Set(shown.filter(isVisible).map(({ threadId }) => threadId));
  const inChats = [
    ...openActions.map(({ action }) => action),
    ...blocked.filter(({ threadId }) => !withRow.has(threadId)),
  ];
  const questions = yield* workflows.questions.pipe(Effect.orElseSucceed(() => []));
  // One read for all of them. A run that also does something else is not among those that wait.
  const waitingRuns =
    questions.length === 0
      ? []
      : yield* workflows
          .list({ status: "waiting" })
          .pipe(Effect.orElseSucceed((): ReadonlyArray<WorkflowRun> => []));
  const runs = new Map(waitingRuns.map((run) => [run.runId, run]));
  yield* Effect.forEach(
    new Set(questions.flatMap(({ runId }) => (runs.has(runId) ? [] : [runId]))),
    (runId) =>
      workflows.get(runId).pipe(
        Effect.map(({ run }) => runs.set(runId, run)),
        Effect.ignore,
      ),
    { concurrency: 4 },
  );
  const asked = questions.map((question) =>
    questionWait(question, runs.get(question.runId), states),
  );
  const paused = yield* workflows
    .list({ status: "paused" })
    .pipe(Effect.orElseSucceed((): ReadonlyArray<WorkflowRun> => []));
  const waits = [
    ...inChats,
    ...asked,
    // One that goes on by itself, or no longer can, needs nobody.
    ...paused
      .filter(({ resumesAt, endedAt }) => resumesAt === null && endedAt === null)
      .map((run) => pausedWait(run, states)),
  ];
  const chats = new Set([...withCard, ...inChats.map(({ threadId }) => threadId)]);
  return {
    cards: cards.filter((card) => card !== null),
    waits,
    pending: new Set([
      ...shells.flatMap(({ pendingRuntimeRequest: card }) => (card === null ? [] : [card.id])),
      ...[...actions.map(({ action }) => action), ...blocked].map(({ requestId }) => requestId),
      ...waits.map(({ requestId }) => requestId),
    ]),
    shells: shells.filter(({ id }) => chats.has(id)),
    ...(nextAt === undefined ? {} : { nextAt: DateTime.formatIso(DateTime.makeUnsafe(nextAt)) }),
  } satisfies OpenCards;
});
