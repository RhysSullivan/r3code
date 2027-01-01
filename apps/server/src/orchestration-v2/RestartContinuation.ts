import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  idleCompactionMessageId,
  idleCompactionOf,
  isCompactionCommandMessage,
  isIdleCompactionRun,
  isOrchestrationV2WorkActive,
  isNativeMaintenanceCommand,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ProjectionRuntimeRecoveryState,
} from "./ProjectionStore.ts";

import * as ServerSettings from "../serverSettings.ts";
import { originalTaskId } from "./captain.ts";
import { isPromptCacheWarm } from "./IdleCompaction.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import {
  type BackgroundWorkLossCause,
  awaitingProviderThreadId,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  continuationFailedBeforePrompt,
  isAwaitedWork,
  isRestartContinuationSource,
  isRestartNoteSource,
  isSettledRun,
  neverStarted,
  turnRanSince,
  restartContinuationBlockReason,
  restartContinuationNote,
  restartContinuationPrompt,
  wakesAfterRestart,
} from "./RestartBackgroundNote.ts";

const MAX_CONTINUATION_CHAIN = 3;
const CONTINUATION_LOOP_WINDOW_MS = 5 * 60 * 1_000;

export function restartContinuationBlocked(
  ...args: Parameters<typeof restartContinuationBlockReason>
) {
  return restartContinuationBlockReason(...args) !== undefined;
}

/** A Stop from the user, or from the parent that delegated the task, that a restart cut short. */
export const restartStopRequested = Effect.fn("RestartContinuation.restartStopRequested")(
  function* <E>(
    getThreadRecords: <K extends ProjectionRecordField>(
      threadId: ThreadId,
      fields: ReadonlyArray<K>,
      filter: ProjectionRecordFilter,
    ) => Effect.Effect<ProjectionRecords<K>, E>,
    thread: Pick<
      ProjectionRuntimeRecoveryState["thread"],
      "id" | "lineage" | "forkedFrom" | "takenOver"
    >,
    source: Pick<OrchestrationV2Run, "id" | "delegatedTaskId" | "requestedAt">,
  ) {
    const { turnItems } = yield* getThreadRecords(thread.id, ["turnItems"], {
      turnItemRunIds: [source.id],
      turnItemTypes: ["run_interrupt_request"],
      turnItemStatuses: ["completed"],
    });
    if (turnItems.some((item) => item.runId === source.id && item.type === "run_interrupt_request"))
      return true;
    const { lineage } = thread;
    const taskId = source.delegatedTaskId ?? originalTaskId(thread);
    if (
      lineage.relationshipToParent !== "subagent" ||
      lineage.parentThreadId === null ||
      taskId === undefined
    )
      return false;
    const task = (yield* getThreadRecords(lineage.parentThreadId, ["subagents"], {
      subagentIds: [taskId],
    })).subagents.find((candidate) => candidate.id === taskId);
    // A settled task no longer owns later work in its thread.
    if (
      task === undefined ||
      task.runId === null ||
      task.result !== null ||
      !isOrchestrationV2WorkActive(task.status)
    )
      return false;
    const { turnItems: parentStops } = yield* getThreadRecords(
      lineage.parentThreadId,
      ["turnItems"],
      {
        turnItemTypes: ["run_interrupt_request"],
        turnItemStatuses: ["completed"],
        turnItemRunIds: [task.runId],
      },
    );
    // Work can start under a run that was stopped before, or a captain can take it over then.
    const sinceMs = Math.max(
      DateTime.toEpochMillis(source.requestedAt),
      thread.takenOver == null ? 0 : Date.parse(thread.takenOver.at),
    );
    return parentStops.some(
      (item) => DateTime.toEpochMillis(item.startedAt ?? item.updatedAt) >= sinceMs,
    );
  },
);

/** App-owned delegations continue in their own threads and report back. */
function hasOpenBackgroundWork(
  projection: Pick<ProjectionRuntimeRecoveryState, "thread" | "runs" | "turnItems">,
  providerThread: ProjectionRuntimeRecoveryState["providerThreads"][number],
): boolean {
  const openItem = projection.turnItems.some((item) => {
    if (item.status !== "pending" && item.status !== "running" && item.status !== "waiting")
      return false;
    if (
      item.type === "subagent" &&
      item.origin === "app_owned" &&
      (item.childThreadId !== null || item.remoteChild !== undefined)
    )
      return false;
    const work = cancelledTurnItemWork(item);
    return (
      work !== undefined &&
      wakesAfterRestart(projection.thread, work) &&
      awaitingProviderThreadId(item, projection.runs) === providerThread.id
    );
  });
  return (
    openItem ||
    (providerThread.ownerNodeId === null &&
      (providerThread.pendingBackgroundTasks ?? []).some((task) =>
        wakesAfterRestart(projection.thread, cancelledRosterTaskWork(task)),
      ))
  );
}

/** Settled runs require a live session so stale crash records cannot wake them. */
export function restartContinuationRun(
  projection: Pick<
    ProjectionRuntimeRecoveryState,
    | "thread"
    | "runs"
    | "providerThreads"
    | "providerSessions"
    | "providerTurns"
    | "runtimeRequests"
    | "turnItems"
  >,
  now: DateTime.Utc,
): OrchestrationV2Run | undefined {
  const latestOf = (runs: ReadonlyArray<OrchestrationV2Run>) =>
    runs.reduce<OrchestrationV2Run | undefined>(
      (latest, candidate) =>
        candidate.status !== "queued" &&
        !neverStarted(candidate) &&
        (!latest || runRanAfter(candidate, latest))
          ? candidate
          : latest,
      undefined,
    );
  const latest = latestOf(projection.runs);
  if (!latest) return;
  if (isIdleCompactionRun(latest)) {
    // The turn before the summary may still wait on a command. Telling it that the command is gone
    // comes first, also when the restart cut the summary itself.
    const waiting = latestOf(projection.runs.filter((run) => !isIdleCompactionRun(run)));
    const source = waiting && continuableRun(projection, waiting, now);
    if (source && isSettledRun(source)) return source;
  }
  return continuableRun(projection, latest, now);
}

function continuableRun(
  projection: Parameters<typeof restartContinuationRun>[0],
  run: OrchestrationV2Run,
  now: DateTime.Utc,
): OrchestrationV2Run | undefined {
  const preparedContinuation =
    run.status === "starting" && run.restartContinuationOfRunId !== undefined;
  const settled = isSettledRun(run);
  if (run.status !== "running" && !preparedContinuation && !settled) return;
  if (restartContinuationBlocked(projection, run, now, settled)) return;
  const liveTurnRequired = !preparedContinuation && !settled;
  if (projection.thread.providerInstanceId !== run.providerInstanceId) return;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === run.providerThreadId,
  );
  if (
    !providerThread ||
    providerThread.appThreadId !== projection.thread.id ||
    providerThread.ownerNodeId !== null ||
    providerThread.providerInstanceId !== run.providerInstanceId ||
    providerThread.nativeThreadRef?.nativeId == null ||
    providerThread.nativeThreadRef.strength !== "strong" ||
    providerThread.nativeThreadRef.driver !== providerThread.driver ||
    (liveTurnRequired && providerThread.status !== "active") ||
    providerThread.status === "closed" ||
    providerThread.status === "archived"
  )
    return;
  const session = projection.providerSessions.find(
    (candidate) => candidate.id === providerThread.providerSessionId,
  );
  // Adapters remain ready during turns; only stopped or failed sessions rule out liveness.
  if (
    session === undefined ||
    session.providerInstanceId !== run.providerInstanceId ||
    session.driver !== providerThread.driver ||
    (!preparedContinuation && (session.status === "stopped" || session.status === "error"))
  )
    return;
  if (settled) return hasOpenBackgroundWork(projection, providerThread) ? run : undefined;
  if (
    liveTurnRequired &&
    !projection.providerTurns.some(
      (turn) =>
        turn.providerThreadId === providerThread.id &&
        turn.runAttemptId === run.activeAttemptId &&
        turn.status === "running",
    )
  )
    return;
  return run;
}

/** The message that continues a cut run. A summary's retry stays recognisable as a summary. */
export const restartContinuationMessageId = (
  source: Pick<OrchestrationV2Run, "id" | "threadId" | "userMessageId">,
): MessageId =>
  isIdleCompactionRun(source)
    ? idleCompactionMessageId(source.threadId, source.id)
    : MessageId.make(`message:restart-continuation:${source.id}`);

export const continueRestartedRun = Effect.fn("RestartContinuation.continueRestartedRun")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly sourceRunId: RunId;
    readonly processLossCount?: number;
    readonly unheldQueuedRunIds?: ReadonlyArray<RunId>;
    readonly cause?: BackgroundWorkLossCause;
  }) {
    const ids = { threadId: input.threadId, sourceRunId: input.sourceRunId };
    const skip = (reason: string) =>
      Effect.logInfo("orchestration-v2.restart-continuation.skipped", { ...ids, reason });
    const settings = yield* ServerSettings.ServerSettingsService;
    const enabled = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (!enabled) return yield* skip("settings-unavailable");
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projection = yield* threads.getThreadRecords(
      input.threadId,
      ["runs", "providerTurns", "attempts", "runtimeRequests", "turnItems"],
      { turnItemTypes: ["secret_request"] },
    );
    if (
      !resolveProjectSettings(enabled, projection.thread.projectId).settings
        .continueThreadsAfterServerUpdate
    )
      return yield* skip("disabled");
    const source = projection.runs.find((run) => run.id === input.sourceRunId);
    if (!source) return yield* skip("source-not-found");
    const messageId = restartContinuationMessageId(source);
    const { messages: sent } = yield* threads.getThreadRecords(input.threadId, ["messages"], {
      messageIds: [messageId, source.userMessageId],
    });
    if (sent.some((message) => message.id === messageId)) return yield* skip("already-dispatched");
    if (
      !isRestartContinuationSource(projection.thread, source, projection.providerTurns) &&
      !continuationFailedBeforePrompt(source, projection.providerTurns)
    )
      return yield* skip("source-ineligible");
    const settled = isRestartNoteSource(source, projection.providerTurns);
    // An agent process that exits by itself often leaves only a dev server behind.
    if (
      input.cause === "provider_exit" &&
      settled &&
      !(source.restartCancelledBackgroundWork ?? []).some(isAwaitedWork)
    )
      return yield* skip("nothing-awaited");
    const reason = restartContinuationBlockReason(projection, source, yield* DateTime.now, settled);
    if (reason) return yield* skip(reason);
    if (turnRanSince(projection.runs, source)) return yield* skip("newer-run");
    if (projection.thread.providerInstanceId !== source.providerInstanceId)
      return yield* skip("provider-changed");
    // A turn that keeps crashing the server would otherwise restart it forever.
    let chainLength = 0;
    const loopWindowStart =
      DateTime.toEpochMillis(source.completedAt ?? source.requestedAt) -
      CONTINUATION_LOOP_WINDOW_MS;
    for (
      let run: OrchestrationV2Run | undefined = source;
      run?.restartContinuationOfRunId !== undefined && chainLength < MAX_CONTINUATION_CHAIN;
      run = projection.runs.find((candidate) => candidate.id === run?.restartContinuationOfRunId)
    ) {
      if (DateTime.toEpochMillis(run.requestedAt) < loopWindowStart) break;
      chainLength += 1;
    }
    if (
      input.processLossCount === undefined
        ? chainLength >= MAX_CONTINUATION_CHAIN
        : input.processLossCount > MAX_CONTINUATION_CHAIN
    ) {
      return yield* Effect.logWarning("orchestration-v2.restart-continuation.skipped", {
        ...ids,
        reason: "restart-limit",
      });
    }
    if (yield* restartStopRequested(threads.getThreadRecords, projection.thread, source))
      return yield* skip("stop-requested");
    const sourceMessage = sent.find((message) => message.id === source.userMessageId);
    const compact =
      sourceMessage && isCompactionCommandMessage(sourceMessage) ? sourceMessage : undefined;
    if (sourceMessage && isNativeMaintenanceCommand(sourceMessage) && (!compact || settled))
      return yield* skip("maintenance-command");
    // With nothing waiting, this /compact only pays off while the cache it was sent to beat is warm.
    if (
      compact &&
      idleCompactionOf(compact) === "beforeCacheExpires" &&
      !projection.runs.some(
        (run) => run.status === "queued" && input.unheldQueuedRunIds?.includes(run.id),
      ) &&
      !isPromptCacheWarm(
        projection.providerTurns,
        source.providerThreadId,
        DateTime.toEpochMillis(yield* DateTime.now),
      )
    )
      return yield* skip("prompt-cache-expired");
    const note = restartContinuationNote(
      source,
      projection.runs,
      projection.providerTurns,
      projection.attempts,
    );
    const text = restartContinuationPrompt(note.work, input.cause);
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:restart-continuation:${input.sourceRunId}`),
        threadId: input.threadId,
        messageId,
        text: compact?.text ?? text,
        idleCompaction: compact && idleCompactionOf(compact),
        notification: compact
          ? undefined
          : {
              source: { kind: "system" },
              outcome: "updated",
              summary:
                input.cause === "provider_exit"
                  ? "The agent runtime exited and stopped background work"
                  : note.settled
                    ? "T3 Code restarted and stopped background work"
                    : "T3 Code restarted and resumed this turn",
              detail: text,
            },
        attachments: [],
        modelSelection: source.modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: compact?.createdBy ?? "agent",
        // A client send would release all holds. An agent's source distinguishes manual and idle compactions.
        creationSource: compact?.createdBy === "agent" ? compact.creationSource : "server",
        restartContinuationOfRunId: input.sourceRunId,
      })
      .pipe(
        Effect.flatMap(({ storedEvents, replayed }) => {
          if (replayed) return skip("command-replayed");
          // A stale command can be accepted with only a metadata update.
          const created = storedEvents.find(
            ({ event }) =>
              event.type === "run.created" &&
              event.payload.restartContinuationOfRunId === source.id,
          );
          if (!created) return skip("no-run-created");
          return Effect.logInfo("orchestration-v2.restart-continuation.dispatched", {
            ...ids,
            runId: created.event.runId,
          });
        }),
        // Disabled instances, and threads above a policy ceiling, cannot resume; still run success
        // cleanup so delegated children recover without futile retries.
        Effect.catchTags({
          ThreadManagementProviderInstanceDisabledError: () => skip("instance-disabled"),
          OrchestratorRuntimeModeAboveCeilingError: () => skip("above-ceiling"),
        }),
      );
  },
  // Declined child continuations still owe parent results; existing continuation runs settle them instead.
  (effect, input) =>
    effect.pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* threads.recoverDelegatedTask(input.threadId, { sourceRunId: input.sourceRunId });
        }),
      ),
    ),
);
