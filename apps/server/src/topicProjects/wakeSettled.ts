// oxlint-disable effecttsgo/node-builtin-import -- settledMessage is a pure synchronous helper that needs a short digest
import * as NodeCrypto from "node:crypto";

import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { isFinalRefusal } from "../peer/linkedMessage.ts";
import * as PeerMessages from "../peer/PeerMessages.ts";
import type { SettledWait } from "./workDone.ts";

/** Longer than the user can take back that they settled something. */
const UNDO_MS = 10_000;
/** Settling a whole list wakes its agents one after another. */
const BETWEEN_MS = 1_500;
const TRY_AGAIN_MS = 30_000;

type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

/** Settling is no answer, and an agent must not take it for one. */
export const settledMessage = (source: string, wait: SettledWait): MessageCommand => {
  // The same for every try at the same settling, so that the agent hears of it once.
  const name = `${source}:${wait.threadId}:${wait.id}:${wait.settledAt}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`server:notification-settled:${name}`),
    // Short, because Codex gets only this id and has to copy it to read the message.
    messageId: MessageId.make(
      `message:notification-settled:${NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 12)}`,
    ),
    threadId: wait.threadId,
    text: `[T3 Code: The user ${wait.isElsewhere === true ? `answered or settled the same question as in ${wait.named} in another place` : `settled ${wait.named} without a reply`}. Take that as done, or as no longer needed, and carry on. It approves nothing: for anything that needs their explicit yes, such as spending, deleting, sending or changing access, ask again or leave that step out. If it was something they had to do, check first that it is really done, before you say so. If it is not, go on with what does not depend on it, and do not ask again right away.]`,
    notification: {
      source: { kind: "system" },
      outcome: "updated",
      summary: "The user settled the notification",
    },
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "agent",
    creationSource: "server",
  };
};

/**
 * Wakes each agent whose notification the user settled, once they can no longer take that back.
 * What is still to be woken is read from where it is kept, so a restart loses none.
 */
export const wakeSettled = Effect.fn("Notifications.wakeSettled")(function* (
  engine: Pick<Orchestrator.OrchestratorV2["Service"], "dispatch" | "getThreadShell">,
  source: {
    readonly name: string;
    readonly settled: Effect.Effect<ReadonlyArray<SettledWait>>;
    readonly woken: (wait: SettledWait) => Effect.Effect<void>;
    /** One value whenever another can have been settled. */
    readonly changes: Stream.Stream<unknown>;
  },
) {
  const peers = yield* PeerMessages.PeerMessages;
  const changed = yield* Queue.sliding<void>(1);
  yield* source.changes.pipe(
    Stream.runForEach(() => Queue.offer(changed, undefined)),
    Effect.forkScoped,
  );
  const nameOf = (wait: SettledWait) => `${wait.id}:${wait.settledAt}`;
  /** When to try again those that could not be woken, which must not hold up the others. */
  const tryAgainAt = new Map<string, number>();
  const wake = Effect.fnUntraced(
    function* (wait: SettledWait) {
      if (wait.environmentId !== undefined) {
        const { text, messageId } = settledMessage(source.name, wait);
        yield* peers
          .send({
            key: messageId,
            environmentId: wait.environmentId,
            threadId: wait.threadId,
            text,
            limits: { runtimeMode: "full-access", interactionMode: "default" },
          })
          .pipe(
            Effect.catchIf(isFinalRefusal, (failure) =>
              Effect.logWarning("A linked agent can no longer hear that its question was settled", {
                threadId: wait.threadId,
                reason: failure.message,
              }),
            ),
          );
        yield* source.woken(wait);
        tryAgainAt.delete(nameOf(wait));
        return;
      }
      const shell = yield* engine.getThreadShell(wait.threadId);
      if (shell !== null && shell.deletedAt === null && shell.archivedAt === null) {
        yield* engine.dispatch(settledMessage(source.name, wait));
      }
      yield* source.woken(wait);
      tryAgainAt.delete(nameOf(wait));
    },
    (effect, wait) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            tryAgainAt.set(nameOf(wait), (yield* Clock.currentTimeMillis) + TRY_AGAIN_MS);
            yield* Effect.logWarning("Could not wake an agent whose notification was settled", {
              cause,
              threadId: wait.threadId,
            });
          }),
        ),
      ),
  );
  /** How long until there is something to do. */
  const next = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const [first] = (yield* source.settled)
      .map((wait) => ({
        wait,
        at: tryAgainAt.get(nameOf(wait)) ?? Date.parse(wait.settledAt) + UNDO_MS,
      }))
      .toSorted((left, right) => left.at - right.at);
    if (first === undefined) return Number.POSITIVE_INFINITY;
    if (first.at > now) return first.at - now;
    yield* wake(first.wait);
    return BETWEEN_MS;
  });
  for (;;) {
    const inMs = yield* next;
    const news = Queue.take(changed);
    yield* inMs === Number.POSITIVE_INFINITY
      ? news
      : // One more that was settled comes after this one anyway.
        Effect.sleep(inMs);
  }
});
