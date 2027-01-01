import { CommandId, type EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpThreadSendResult } from "@t3tools/contracts/orchestratorMcp";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";

const MAX_ERROR_CHARS = 2_000;
const MAX_TITLE_CHARS = 500;
/**
 * Leaves room for the words around it in one message. The error and the title are quoted in JSON,
 * which can take six characters for one.
 */
export const MAX_NEWS_CHARS = PROVIDER_SEND_TURN_MAX_INPUT_CHARS - 20_000;
/** A thread that ended hands its news to the one that started it, but not without end. */
const MAX_PARENTS = 10;
const retryBackoff = Schedule.exponential(Duration.seconds(2)).pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(5))),
  ),
  Schedule.upTo({ duration: Duration.hours(24) }),
);

/** What `t3_thread_read` says about where a thread stands. */
const ThreadState = Schema.Struct({
  threadId: ThreadId,
  archived: Schema.Boolean,
  parentThreadId: Schema.NullOr(ThreadId),
});
type ThreadState = typeof ThreadState.Type;

export interface StartFailure {
  readonly task: ScheduledTask;
  readonly startedAtIso: string;
  readonly error: string;
  /**
   * What the check's script found: "kept" while the scheduler still tries to bring it to an agent,
   * or the message once it gave up, of at most `MAX_NEWS_CHARS`.
   */
  readonly news?: "kept" | { readonly givenUp: string };
}

/**
 * Tells the thread that made a schedule when a run ends before its prompt reaches an agent: no
 * agent is there to say so, and nobody opens the failed thread. One message per error and day,
 * so a schedule that fails every minute does not flood its owner.
 */
export class StartFailureNotices extends Context.Service<
  StartFailureNotices,
  {
    /** Whether a thread was told. Retries while the owner's machine is out of reach. */
    readonly send: (failure: StartFailure) => Effect.Effect<boolean>;
  }
>()("t3/scheduledTasks/StartFailureNotices") {}

/** The thread to tell, or null for a schedule nobody's thread is on record for. */
export const startFailureOwner = ({ createdFrom, threadId }: ScheduledTask): ThreadId | null =>
  createdFrom?.threadId ?? (threadId === null ? null : ThreadId.make(threadId));

const noticeText = ({ task, error, news }: StartFailure, machine: string | null) => {
  const title = JSON.stringify(task.title.slice(0, MAX_TITLE_CHARS));
  const on = machine === null ? "" : ` on ${machine}`;
  const about = `scheduledTaskId: ${task.id}
Error: ${JSON.stringify(error.slice(0, MAX_ERROR_CHARS))}`;
  if (news === "kept")
    return `The schedule ${title}${on} found something but could not start its run. What it found is kept, and the run is tried again by itself for a day, so do not do its work. Only remove the cause if you can. Saving the schedule tries again at once.

${about}`;
  if (news !== undefined)
    return `The schedule ${title}${on} found something, but for a day no run could bring it to an agent. It is not tried again, so nobody has acted on it. Do what is still needed of the work below, or tell whoever is waiting for it. Fix the cause too, if you can.

${about}

The message its run would have had:
${news.givenUp}`;
  const again =
    task.schedule.type === "once"
      ? "It was a one-time run, so it does not run again by itself."
      : "Its next run fails the same way until the cause is gone. You hear about this once a day.";
  return `The schedule ${title}${on} could not start, so its work was not done. ${again}

Make sure the work still happens if it is still needed: fix the cause and run the schedule again, or do the work yourself. If you cannot, tell whoever is waiting for it.

scheduledTaskId: ${task.id}
Error: ${JSON.stringify(error.slice(0, MAX_ERROR_CHARS))}`;
};

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const digest = yield* Digest.Digest;
  const environment = yield* ServerEnvironment.ServerEnvironment;

  /** The owner, or the nearest thread above it that still takes messages. */
  const reachable = Effect.fn("StartFailureNotices.reachable")(function* <E>(
    owner: ThreadId,
    read: (threadId: ThreadId) => Effect.Effect<ThreadState | null, E>,
  ) {
    let id: ThreadId | null = owner;
    for (let depth = 0; id !== null && depth <= MAX_PARENTS; depth++) {
      const thread: ThreadState | null = yield* read(id);
      if (thread === null || !thread.archived) return thread?.threadId ?? null;
      id = thread.parentThreadId;
    }
    return null;
  });

  /** The same words to the same thread on the same day are one message, however often sent. */
  const noticeKey = ({ startedAtIso }: StartFailure, threadId: ThreadId, text: string) =>
    digest
      .digest(
        Digest.sha256,
        new TextEncoder().encode(`${startedAtIso.slice(0, 10)}\n${threadId}\n${text}`),
      )
      .pipe(Effect.map(Hex.encode));

  const sendHere = Effect.fn("StartFailureNotices.sendHere")(
    function* (failure: StartFailure, owner: ThreadId) {
      const threadId = yield* reachable(owner, (id) =>
        threads.getThreadShell(id).pipe(
          Effect.map((shell) =>
            shell === null
              ? null
              : {
                  threadId: shell.id,
                  archived: shell.archivedAt !== null || shell.deletedAt !== null,
                  parentThreadId: shell.lineage.parentThreadId,
                },
          ),
        ),
      );
      if (threadId === null) return false;
      const text = noticeText(failure, null);
      const key = yield* noticeKey(failure, threadId, text);
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:schedule-start-failure:${key}`),
        threadId,
        messageId: MessageId.make(`message:schedule-start-failure:${key}`),
        text,
        notification: {
          source: { kind: "system" },
          outcome: "failed",
          summary: "A schedule could not start",
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
      return true;
    },
    Effect.retry({
      schedule: retryBackoff,
      while: (error) =>
        error._tag === "OrchestratorProjectionError" || error._tag === "OrchestratorDispatchError",
    }),
  );

  const sendThere = Effect.fn("StartFailureNotices.sendThere")(
    function* (failure: StartFailure, owner: ThreadId, environmentId: EnvironmentId) {
      const { runtimeMode, interactionMode } = failure.task;
      const link = { environmentId, limits: { runtimeMode, interactionMode } };
      const threadId = yield* reachable(owner, (id) =>
        peers
          .call({
            ...link,
            tool: "t3_thread_read",
            arguments: { threadId: id, limit: 1 },
            success: Schema.Struct({ thread: ThreadState }),
          })
          .pipe(Effect.map(({ thread }) => thread)),
      );
      if (threadId === null) return false;
      const message = noticeText(failure, (yield* environment.getDescriptor).label);
      yield* peers.call({
        ...link,
        tool: "t3_thread_send",
        arguments: {
          threadId,
          message,
          mode: "queue",
          clientRequestId: `schedule-start-failure:${yield* noticeKey(failure, threadId, message)}`,
        },
        success: OrchestratorMcpThreadSendResult,
      });
      return true;
    },
    // Every other code is a refusal no retry changes. This one is also how a machine that is
    // restarting or out of reach reads.
    Effect.retry({
      schedule: retryBackoff,
      while: (error) => error.code === "orchestration_error",
    }),
  );

  const send: StartFailureNotices["Service"]["send"] = Effect.fn("StartFailureNotices.send")(
    function* (failure) {
      const owner = startFailureOwner(failure.task);
      if (owner === null) return false;
      const environmentId = failure.task.createdFrom?.environmentId;
      return yield* environmentId === undefined
        ? sendHere(failure, owner)
        : sendThere(failure, owner, environmentId);
    },
    (effect, { task }) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not tell a schedule's owner that it did not start", {
            taskId: task.id,
            cause,
          }).pipe(Effect.as(false)),
        ),
      ),
  );

  return StartFailureNotices.of({ send });
});

export const layer = Layer.effect(StartFailureNotices, make);
