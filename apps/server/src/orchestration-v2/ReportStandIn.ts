import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { reportLabel } from "@t3tools/provider-core/server/notification";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { isFinalRefusal } from "../peer/linkedMessage.ts";
import * as PeerMessages from "../peer/PeerMessages.ts";
import { forkParked } from "../serverActivation.ts";
import * as TopicProjectStore from "../topicProjects/TopicProjectStore.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Hands on the report of a delegated task whose caller was archived or deleted before it read it:
 * to the next living chat above, else to the captain of the project, else to the chat in a linked
 * environment that all of it was for, else back to the worker, which then tells the user itself.
 */
export class ReportStandIn extends Context.Service<
  ReportStandIn,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ReportStandIn") {}

const MAX_REPORT_CHARS = 20_000;

type Task = Pick<
  OrchestrationV2Subagent,
  | "id"
  | "threadId"
  | "childThreadId"
  | "remoteChild"
  | "remoteResultRunId"
  | "createdBy"
  | "status"
  | "title"
  | "prompt"
  | "result"
  | "completionWake"
  | "completionDelivery"
>;

/** Whether a task ended with a report that nobody got, only because its caller was gone. */
const isReportLost = (task: Task) =>
  (task.status === "completed" || task.status === "failed") &&
  // Its caller did not want to hear of a quiet one.
  task.completionWake !== undefined &&
  task.completionDelivery?.state === "disposed" &&
  task.completionDelivery.callerGone === true &&
  (task.result ?? "").trim() !== "";

/** Short enough for any key it goes into. Tasks that one answer ended share their report. */
const reportKey = (task: Task) =>
  canonicalJsonDigest(
    task.remoteChild === undefined || task.remoteResultRunId === undefined
      ? [task.id]
      : [
          task.threadId,
          task.remoteChild.environmentId,
          task.remoteChild.threadId,
          task.remoteResultRunId,
        ],
  );

const labelOf = (task: Task) => reportLabel(task.title?.trim() || task.prompt);

const isLiving = (thread: Pick<OrchestrationV2AppThread, "archivedAt" | "deletedAt">) =>
  thread.archivedAt === null && thread.deletedAt === null;

/** Who can take a report: a chat here or in a linked environment, or the one who wrote it. */
interface Recipient {
  readonly threadId: ThreadId;
  readonly environmentId?: EnvironmentId | undefined;
  readonly is: "caller" | "chat" | "worker";
}

/** How one that could not be handed on is tried again; tests step it faster. */
export const RetrySchedule = Context.Reference<Schedule.Schedule<unknown>>(
  "t3/orchestration-v2/ReportStandIn/RetrySchedule",
  {
    defaultValue: () =>
      Schedule.spaced("1 minute").pipe(
        Schedule.upTo({ duration: ProjectionStore.REPORT_IS_NEWS_FOR }),
      ),
  },
);

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const peers = yield* PeerMessages.PeerMessages;
  const retrySchedule = yield* RetrySchedule;

  /** Everyone who may take it, best first, whether they still can or not. */
  const recipientsOf = Effect.fnUntraced(function* (task: Task, caller: OrchestrationV2AppThread) {
    const found: Array<Recipient> = [];
    const chain = new Set<ThreadId>();
    let next: OrchestrationV2AppThread | null = caller;
    while (next !== null && !chain.has(next.id)) {
      const current: OrchestrationV2AppThread = next;
      const { delegatedFrom, id } = current;
      const lineage: OrchestrationV2AppThread["lineage"] = current.lineage;
      chain.add(id);
      found.push({ threadId: id, is: id === caller.id ? "caller" : "chat" });
      if (delegatedFrom != null && delegatedFrom.takenOver !== true) {
        const { environmentId, threadId } = delegatedFrom;
        found.push({ threadId, environmentId, is: "chat" });
        break;
      }
      next =
        lineage.relationshipToParent === "subagent" && lineage.parentThreadId !== null
          ? yield* projections.findThread(lineage.parentThreadId)
          : null;
    }
    const { childThreadId, remoteChild } = task;
    const near = new Set([...chain, ...(childThreadId === null ? [] : [childThreadId])]);
    for (const { coordinatorThreadId, threadIds } of yield* projects.records) {
      if (
        coordinatorThreadId !== null &&
        coordinatorThreadId !== childThreadId &&
        threadIds.some((threadId) => near.has(threadId))
      )
        found.push({ threadId: coordinatorThreadId, is: "chat" });
    }
    // Whoever wrote to a worker themselves read its answer there.
    if (task.createdBy !== "user") {
      if (childThreadId !== null) found.push({ threadId: childThreadId, is: "worker" });
      else if (remoteChild !== undefined) {
        const { environmentId, threadId } = remoteChild;
        found.push({ threadId, environmentId, is: "worker" });
      }
    }
    return found;
  });

  const textFor = (task: Task, to: Recipient) => {
    const { childThreadId, remoteChild } = task;
    const report = task.result!.trim();
    const where = `threadId ${childThreadId ?? remoteChild?.threadId}${
      childThreadId === null && remoteChild !== undefined
        ? ` and environmentId ${remoteChild.environmentId}`
        : ""
    }`;
    const quoted =
      report.length > MAX_REPORT_CHARS
        ? `${report.slice(0, MAX_REPORT_CHARS)}\n[Cut here. t3_thread_read with ${where} shows all of it.]`
        : report;
    if (to.is === "worker") {
      return `[T3 Code: The chat that gave you this work was archived or deleted before it read how the work ended, and no other chat takes its reports. So the user has not heard of it. If they can use the result now, must do or decide something, or something went wrong for them, tell them yourself now: call \`send_to_user\` with \`mention\`, once, in words that make sense without having read anything else. This replaces any instruction to leave that to the chat that started you. If none of it is for them, or you already told them, end your turn without a message. Do not start new work.]${
        task.status === "failed" ? `\n\nIt ended with this error:\n${quoted}` : ""
      }`;
    }
    const label = labelOf(task);
    const why =
      to.is === "caller"
        ? "This chat was archived meanwhile, so its report comes only now."
        : "The chat that gave it was archived or deleted before it read the report, so the report comes to you instead, and to nobody else.";
    return `Delegated task ${task.id}${label === undefined ? "" : ` "${label}"`} [${task.status}] has ended. ${why} It worked in ${where}. Treat it like a report of a thread of your own: check it against what the user asked for, and if it brings something they should hear of, tell them, because nobody else will.\n\nIts report:\n${quoted}`;
  };

  /** False when it can never arrive there. Any other failure is worth another try. */
  const send = Effect.fnUntraced(function* (task: Task, key: string, to: Recipient) {
    const text = textFor(task, to);
    const { environmentId, threadId } = to;
    if (environmentId !== undefined) {
      return yield* peers
        .send({
          key: `report-stand-in:${key}`,
          environmentId,
          threadId,
          text,
          limits: { runtimeMode: "full-access", interactionMode: "default" },
        })
        .pipe(
          Effect.as(true),
          Effect.catchIf(
            // It is refused even for its queue, so it is archived.
            (failure) => isFinalRefusal(failure) || failure.code === "thread_not_sendable",
            ({ message }) =>
              Effect.logInfo("a linked chat cannot take a report whose own chat is gone", {
                taskId: task.id,
                threadId,
                reason: message,
              }).pipe(Effect.as(false)),
          ),
        );
    }
    const commandId = CommandId.make(`server:report-stand-in:${key}:${threadId}`);
    const wasTaken = receipts
      .getByCommandId(commandId)
      .pipe(Effect.map(Option.map(({ status }) => status === "accepted")));
    const before = yield* wasTaken;
    if (Option.isSome(before)) return before.value;
    const thread = yield* projections.findThread(threadId);
    if (thread === null || !isLiving(thread)) return false;
    const label = labelOf(task);
    return yield* engine
      .dispatch({
        type: "message.dispatch",
        commandId,
        threadId,
        messageId: MessageId.make(
          `${to.is === "worker" ? Orchestrator.TELL_USER_MESSAGE_PREFIX : "message:report-stand-in:"}${key}`,
        ),
        text,
        notification: {
          source: {
            kind: "delegated_task",
            taskIds: [task.id],
            ...(task.childThreadId === null ? {} : { childThreadId: task.childThreadId }),
          },
          outcome: task.status === "failed" ? "failed" : "completed",
          summary: `Delegated task${label === undefined ? "" : ` "${label}"`} sent its report here, because its own chat was gone`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.as(true),
        // It may have arrived, or been refused for good, whatever the error says.
        Effect.catch((error) =>
          Effect.flatMap(
            wasTaken,
            Option.match({
              onNone: () => Effect.fail(error),
              onSome: (taken) => Effect.succeed(taken),
            }),
          ),
        ),
      );
  });

  /**
   * Who gets it is written down before it is sent, and so is a refusal. A try after a lost answer
   * or a restart then goes to the same one, and to another only when that one can never take it.
   */
  const handOn = Effect.fnUntraced(function* (task: Task, caller: OrchestrationV2AppThread) {
    const key = reportKey(task);
    const noteId = (note: string) => CommandId.make(`server:report-stand-in:${key}:${note}`);
    const note = Effect.fnUntraced(function* (name: string, threadId: ThreadId) {
      yield* receipts.insertIfAbsent({
        commandId: noteId(name),
        threadId,
        commandType: "report.stand-in",
        acceptedAt: yield* DateTime.now,
        resultSequence: 0,
        status: "accepted",
        error: null,
      });
    });
    const noted = (name: string) => receipts.getByCommandId(noteId(name));
    if (Option.isSome(yield* noted("done"))) return;
    const recipients = yield* recipientsOf(task, caller);
    const refused = new Set<ThreadId>();
    for (let attempt = 0; ; attempt += 1) {
      const chosen = yield* noted(`to-${attempt}`);
      let to: Recipient | undefined;
      if (Option.isSome(chosen)) {
        const { threadId } = chosen.value;
        // One that is no longer among them was a project's main chat here.
        to = recipients.find((one) => one.threadId === threadId) ?? { threadId, is: "chat" };
      } else {
        for (const one of recipients) {
          if (refused.has(one.threadId)) continue;
          if (one.environmentId === undefined) {
            const thread = yield* projections.findThread(one.threadId);
            if (thread === null || !isLiving(thread)) continue;
          }
          to = one;
          break;
        }
        if (to === undefined) {
          return yield* Effect.logWarning("nobody can take a report whose own chat is gone", {
            taskId: task.id,
          });
        }
        yield* note(`to-${attempt}`, to.threadId);
      }
      if (Option.isNone(yield* noted(`refused-${attempt}`))) {
        if (yield* send(task, key, to)) {
          yield* note("done", to.threadId);
          return yield* Effect.logInfo("handed on a report whose own chat is gone", {
            taskId: task.id,
            to: to.threadId,
          });
        }
        yield* note(`refused-${attempt}`, to.threadId);
      }
      refused.add(to.threadId);
    }
  });

  const lock = yield* KeyedLock.make<string>();
  const settle = (task: Task) =>
    lock
      .withLock(
        reportKey(task),
        Effect.gen(function* () {
          const caller = yield* projections.findThread(task.threadId);
          if (caller !== null) yield* handOn(task, caller);
        }),
      )
      .pipe(
        Effect.tapError((error) =>
          Effect.logWarning("handing on a report whose own chat is gone failed", {
            taskId: task.id,
            error,
          }),
        ),
        Effect.retry(retrySchedule),
        Effect.ignoreCause({ log: true }),
      );

  const handle: ReportStandIn["Service"]["handle"] = (event) =>
    event.type === "subagent.updated" && isReportLost(event.payload)
      ? settle(event.payload)
      : Effect.void;

  const start: ReportStandIn["Service"]["start"] = Effect.fn("ReportStandIn.start")(function* () {
    const reports = yield* KeyedLock.makeRunner<string>();
    yield* forkParked(
      Effect.gen(function* () {
        // Listening starts first, so nothing falls between the two.
        yield* Stream.runForEach(engine.streamReactorEvents("lifecycle"), (event) =>
          event.type === "subagent.updated" && isReportLost(event.payload)
            ? reports.run(reportKey(event.payload), handle(event))
            : Effect.void,
        ).pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped({ startImmediately: true }));
        // What ended just before a restart was perhaps not handed on.
        const since = DateTime.subtractDuration(
          yield* DateTime.now,
          ProjectionStore.REPORT_IS_NEWS_FOR,
        );
        for (const { parentThreadId, taskId } of yield* projections.getDroppedReports(since)) {
          const { subagents } = yield* projections.getThreadRecords(parentThreadId, ["subagents"], {
            subagentIds: [taskId],
          });
          for (const task of subagents) {
            if (isReportLost(task)) yield* reports.run(reportKey(task), settle(task));
          }
        }
      }).pipe(Effect.ignoreCause({ log: true })),
    );
  });

  return ReportStandIn.of({ start, handle });
});

export const layer = Layer.effect(ReportStandIn, make);
