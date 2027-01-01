import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadReference,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

type ThreadOnTheWay = Pick<
  OrchestrationV2AppThread,
  | "id"
  | "title"
  | "lineage"
  | "delegatedFrom"
  | "startedFor"
  | "captain"
  | "agentGroup"
  | "deletedAt"
>;

/**
 * The chat in the thread lists that work started for `reference` belongs to: the top of the threads
 * above it, however many workers are between. A deleted worker still leads on to its parent. A
 * reference to another environment is the end of the way here, whether that environment answers or
 * not. Undefined when nothing here is listed: the chat is gone, or agents share it.
 */
export const listedChatFor = Effect.fn("startedFor.listedChatFor")(function* <E, R>(
  find: (threadId: ThreadId) => Effect.Effect<ThreadOnTheWay | null, E, R>,
  reference: OrchestrationV2ThreadReference,
) {
  const seen = new Set<ThreadId>();
  let next = reference;
  while (next.environmentId === undefined) {
    if (seen.has(next.threadId)) return undefined;
    seen.add(next.threadId);
    const thread: ThreadOnTheWay | null = yield* find(next.threadId);
    if (thread === null || thread.agentGroup === true) return undefined;
    const { lineage, delegatedFrom, startedFor } = thread;
    if (!isListedThreadLineage(lineage) && lineage.parentThreadId !== null) {
      next = { threadId: lineage.parentThreadId };
    } else if (delegatedFrom != null) {
      const { environmentId, threadId, title } = delegatedFrom;
      next = { environmentId, threadId, title };
    } else if (startedFor != null && thread.captain == null) {
      next = startedFor;
    } else if (thread.deletedAt !== null || !isListedThreadLineage(lineage)) {
      return undefined;
    } else {
      return { threadId: thread.id, title: thread.title } satisfies OrchestrationV2ThreadReference;
    }
  }
  return next;
});
