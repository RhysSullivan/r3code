import { CommandId, type RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { reportLabel } from "@t3tools/provider-core/server/notification";
import * as KeyedLock from "@t3tools/shared/KeyedLock";

import { forkParked } from "../serverActivation.ts";
import * as TopicProjectStore from "../topicProjects/TopicProjectStore.ts";
import { originalTaskId } from "./captain.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  delegatedTaskRuns,
  isQuietFollowup,
  parentJoinedFollowup,
} from "./RestartBackgroundNote.ts";
import { asksCaller, callersOf, questionWakeId } from "./workerQuestion.ts";

export class DelegatedTaskQuestionReactor extends Context.Service<
  DelegatedTaskQuestionReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/DelegatedTaskQuestionReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* TopicProjectStore.TopicProjectStore;

  const wakeCaller = Effect.fnUntraced(function* (
    task: Pick<OrchestrationV2Subagent, "id" | "title" | "prompt" | "childThreadId">,
    request: OrchestrationV2RuntimeRequest,
    caller: Pick<OrchestrationV2AppThread, "id" | "captain">,
    /** The agent that gave the task is gone, and this one hears of it in its place. */
    standsIn = false,
  ) {
    if (task.childThreadId === null) return;
    const label = reportLabel(task.title?.trim() || task.prompt);
    const name = `Delegated task ${task.id}${standsIn ? ", whose own caller is gone," : ""}`;
    const situation =
      request.responseCapability.type === "message"
        ? `${name} asked a question and is still working.`
        : `${name} is blocked on a question and cannot continue until it is answered.`;
    yield* engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:delegated-task-question:${caller.id}:${request.id}`),
      threadId: caller.id,
      messageId: questionWakeId(caller.id, request.id),
      text: `${situation} It asks you, not the user. Read it with t3_pending_request action read, threadId ${task.childThreadId}, and requestId ${request.id}. Answer it with action respond, from the task, the user's instructions, what you know, or what ${caller.captain == null ? "you" : "a thread"} can find out. Decide what has a sensible default. Leave it open only if just the user can answer: a decision that is theirs, an approval, a sign-in, or a secret, or when you are not sure that you may. When you end your turn with it open, T3 Code asks them in their Notifications and they answer in that thread, so do not repeat it to them. If it is no longer pending, it was answered or dismissed.`,
      notification: {
        source: { kind: "delegated_task", taskIds: [task.id], childThreadId: task.childThreadId },
        outcome: "updated",
        summary: `Delegated task${label === undefined ? "" : ` "${label}"`} has a question`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  const cancelQueuedWakes = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    const parent = yield* projections.getThreadRecords(parentThreadId, ["runs"], {
      runStatuses: ["queued"],
    });
    for (const requestId of requestIds) {
      const key = `${parentThreadId}:${requestId}`;
      const messageId = questionWakeId(parentThreadId, requestId);
      const queued = parent.runs.find(
        (run) => run.status === "queued" && run.userMessageId === messageId,
      );
      if (queued === undefined) continue;
      yield* engine
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`server:delegated-task-question-cancel:${key}`),
          threadId: parentThreadId,
          runId: queued.id,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("cancelling a delegated task question wake failed", {
              threadId: parentThreadId,
              requestId,
              cause,
            }),
          ),
        );
    }
  });

  const isForCaller = (childThreadId: ThreadId) =>
    projections
      .getThreadShell(childThreadId)
      .pipe(Effect.map((shell) => shell === null || asksCaller(shell)));
  const callersOfChild = (child: OrchestrationV2AppThread) =>
    projects.records.pipe(
      Effect.orElseSucceed(() => []),
      Effect.map((records) => callersOf(child, records)),
    );
  /** One that stands in for the agent that gave the work hears of a question's end as well. */
  const cancelWakesOf = Effect.fnUntraced(function* (
    child: OrchestrationV2AppThread,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    for (const threadId of yield* callersOfChild(child)) {
      yield* cancelQueuedWakes(threadId, requestIds);
    }
  });

  /** Who hears of a worker's question once the agent that gave it the work is gone. */
  const nextCaller = Effect.fnUntraced(function* (child: OrchestrationV2AppThread) {
    for (const threadId of yield* callersOfChild(child)) {
      if (threadId === child.lineage.parentThreadId) continue;
      const thread = yield* projections.getThread(threadId).pipe(Effect.option);
      if (
        Option.isSome(thread) &&
        thread.value.archivedAt === null &&
        thread.value.deletedAt === null
      )
        return thread.value;
    }
    return undefined;
  });

  // Runs for every domain event; most events return before any work is needed.
  const handle: DelegatedTaskQuestionReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "run.updated") {
        if (!["completed", "failed", "waiting"].includes(event.payload.status)) return;
        const parent = yield* projections.getThreadRecords(event.threadId, ["subagents"], {
          subagentRunIds: [event.payload.id],
          subagentStatuses: ["idle", "pending", "running", "waiting"],
        });
        if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) return;
        for (const task of parent.subagents) {
          if (
            task.origin !== "app_owned" ||
            task.completionWake !== "settled_only" ||
            task.completionDelivery?.state === "disposed" ||
            task.childThreadId === null
          ) {
            continue;
          }
          // A question can arrive after the parent read, so check each child separately.
          const child = yield* projections.getThreadRecords(
            task.childThreadId,
            ["runtimeRequests"],
            {
              runtimeRequestStatuses: ["pending"],
            },
          );
          const questions = child.runtimeRequests.filter(
            ({ kind, responseCapability }) =>
              kind === "user_input" && responseCapability.type === "live",
          );
          if (questions.length === 0 || !(yield* isForCaller(task.childThreadId))) continue;
          for (const request of questions) {
            yield* wakeCaller(task, request, parent.thread).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("catching up a delegated task question failed", {
                  taskId: task.id,
                  requestId: request.id,
                  cause,
                }),
              ),
            );
          }
        }
        return;
      }
      if (event.type === "subagent.updated") {
        const task = event.payload;
        if (
          task.origin !== "app_owned" ||
          task.childThreadId === null ||
          !["completed", "failed", "cancelled", "interrupted"].includes(task.status)
        ) {
          return;
        }
        // A settled task can no longer use an answer to its still-pending questions.
        const { runtimeRequests } = yield* projections.getThreadRecords(task.childThreadId, [
          "runtimeRequests",
        ]);
        const questions = runtimeRequests.filter((request) => request.kind === "user_input");
        if (questions.length === 0) return;
        const { nodes } = yield* projections.getThreadRecords(task.childThreadId, ["nodes"], {
          nodeIds: questions.map((request) => request.nodeId),
        });
        const child = yield* projections.getThreadRecords(task.childThreadId, ["runs"], {
          runIds: nodes.flatMap((node) => node.runId ?? []),
        });
        const taskRunIds = new Set(
          child.runs
            .filter(
              (run) =>
                run.delegatedTaskId === task.id ||
                (run.delegatedTaskId === undefined && originalTaskId(child.thread) === task.id),
            )
            .map((run) => run.id),
        );
        // A thread that moved to another captain takes its questions along: its runs name new tasks.
        const moved = child.thread.lineage.parentThreadId !== task.threadId;
        const taskNodeIds = new Set(
          nodes
            .filter((node) => node.runId !== null && taskRunIds.has(node.runId))
            .map((node) => node.id),
        );
        yield* cancelQueuedWakes(
          task.threadId,
          questions
            .filter((request) => moved || taskNodeIds.has(request.nodeId))
            .map((request) => request.id),
        );
        return;
      }
      if (event.type !== "runtime-request.updated" || event.payload.kind !== "user_input") {
        return;
      }
      const child = yield* projections.getThread(event.threadId);
      const parentThreadId = child.lineage.parentThreadId;
      if (parentThreadId === null) return;
      const request = yield* projections.getRuntimeRequest(event.threadId, event.payload.id);
      if (event.payload.status !== "pending" || request?.status !== "pending") {
        yield* cancelWakesOf(child, [event.payload.id]);
        return;
      }
      if (!(yield* isForCaller(event.threadId))) return;
      const {
        runs: [askingRun],
      } = yield* projections.getThreadRecords(child.id, ["runs"], {
        runIds: event.runId === undefined ? [] : [event.runId],
      });
      const run =
        askingRun ??
        (yield* projections.getThreadRecords(child.id, ["runs"], { latestRunLimit: 1 })).runs[0];
      const taskId = run?.delegatedTaskId ?? originalTaskId(child);
      if (taskId === undefined) return;
      const parent = yield* projections.getThreadRecords(parentThreadId, ["subagents", "runs"], {
        subagentIds: [taskId],
        runStatuses: ["preparing", "starting", "running"],
      });
      const task = parent.subagents.find((candidate) => candidate.origin === "app_owned");
      if (task === undefined) return;
      if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) {
        const next = yield* nextCaller(child);
        if (next !== undefined) yield* wakeCaller(task, request, next, true);
        return;
      }
      if (isQuietFollowup(task, child)) {
        const controls = yield* projections.getDelegatedChildControls(child.id, {
          taskIds: [task.id],
          windowSize: Orchestrator.DELEGATED_CHILD_RUN_WINDOW,
        });
        const { messages } = yield* projections.getThreadRecords(child.id, ["messages"], {
          messageRoles: ["user"],
          messageRunIds: delegatedTaskRuns(controls, task.id).map(({ id }) => id),
        });
        if (!parentJoinedFollowup(messages, parentThreadId)) return;
      }
      // A blocking delegate_task wait delivers the question itself.
      if (
        task.completionWake === "settled_only" &&
        event.payload.responseCapability.type === "live" &&
        parent.runs.some((run) => run.id === task.runId)
      ) {
        return;
      }
      yield* wakeCaller(task, request, parent.thread);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("waking the parent of a delegated task question failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  // Every wake and cancel goes to the parent, so keying by it keeps a question's wake ahead of
  // its task's cancel while a busy parent's lock delays only that parent's reactions.
  const parentOf = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "run.updated":
        return Effect.succeed(event.threadId);
      case "subagent.updated":
        return Effect.succeed(event.payload.threadId);
      case "runtime-request.updated":
        return event.payload.kind === "user_input"
          ? projections
              .getThread(event.threadId)
              .pipe(Effect.map((child) => child.lineage.parentThreadId))
          : Effect.succeed(null);
      default:
        return Effect.succeed(null);
    }
  };

  const start: DelegatedTaskQuestionReactor["Service"]["start"] = Effect.fn(
    "DelegatedTaskQuestionReactor.start",
  )(function* () {
    const parentReactions = yield* KeyedLock.makeRunner<ThreadId>();
    yield* forkParked(
      Stream.runForEach(engine.streamReactorEvents("lifecycle"), (event) =>
        parentOf(event).pipe(
          Effect.flatMap((parentThreadId) =>
            parentThreadId === null
              ? Effect.void
              : parentReactions.run(parentThreadId, handle(event)),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("finding the parent of a delegated task question failed", {
              threadId: event.threadId,
              cause,
            }),
          ),
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("delegated task question event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, handle } satisfies DelegatedTaskQuestionReactor["Service"];
});

export const layer = Layer.effect(DelegatedTaskQuestionReactor, make);
