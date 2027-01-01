import { MessageId, type RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

type Worker = Pick<OrchestrationV2ThreadShell, "id" | "lineage">;

/** Whether a thread asks another agent. Once the user wrote to it, it asks them. */
export const asksCaller = (
  shell: Pick<
    OrchestrationV2ThreadShell,
    "lineage" | "delegatedFrom" | "latestUserAuthoredMessageAt" | "latestUserMessageAt"
  >,
) => {
  const { latestUserAuthoredMessageAt: wroteAt, latestUserMessageAt: latestAt } = shell;
  return (
    isDelegatedAppThread(shell) &&
    (wroteAt == null || (latestAt !== null && DateTime.isLessThan(wroteAt, latestAt)))
  );
};

/** The message that brings a worker's question to the agent of `threadId`. */
export const questionWakeId = (threadId: ThreadId, requestId: RuntimeRequestId) =>
  MessageId.make(`message:delegated-task-question:${threadId}:${requestId}`);

/**
 * The chats whose agent a worker's question can go to, best first: the one that gave it the work,
 * the one all of it began in, and the captain of the project.
 */
export const callersOf = (
  { id, lineage }: Worker,
  projects: ReadonlyArray<{
    readonly coordinatorThreadId: ThreadId | null;
    readonly threadIds: ReadonlyArray<ThreadId>;
  }>,
): ReadonlyArray<ThreadId> => {
  const near = [lineage.parentThreadId, lineage.rootThreadId].filter(
    (threadId): threadId is ThreadId => threadId !== null && threadId !== id,
  );
  const captains = projects.flatMap(({ coordinatorThreadId, threadIds }) =>
    coordinatorThreadId !== null &&
    coordinatorThreadId !== id &&
    threadIds.some((threadId) => threadId === id || near.includes(threadId))
      ? [coordinatorThreadId]
      : [],
  );
  return [...new Set([...near, ...captains])];
};
