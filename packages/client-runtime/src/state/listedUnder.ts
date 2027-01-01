import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";

export type ListableThread = Pick<OrchestrationV2ThreadShell, "lineage"> & {
  readonly [Key in "delegatedFrom" | "startedFor" | "captain"]?:
    | OrchestrationV2ThreadShell[Key]
    | null;
};

/**
 * The chat an agent or a schedule started this thread for. It only lists the thread: it does not
 * run it, and hears nothing of it. Null when another thread runs it, and for a captain.
 */
export function startedForRef(
  environmentId: EnvironmentId,
  thread: ListableThread,
): ScopedThreadRef | null {
  const { startedFor } = thread;
  return startedFor == null ||
    thread.delegatedFrom != null ||
    thread.captain != null ||
    !isListedThreadLineage(thread.lineage)
    ? null
    : {
        environmentId: startedFor.environmentId ?? environmentId,
        threadId: startedFor.threadId,
      };
}

/** The thread that lists this one although its lineage names no parent here, if any. */
export const linkedParentOf = (
  environmentId: EnvironmentId,
  thread: ListableThread,
): ScopedThreadRef | null =>
  thread.delegatedFrom != null
    ? {
        environmentId: thread.delegatedFrom.environmentId,
        threadId: thread.delegatedFrom.threadId,
      }
    : startedForRef(environmentId, thread);
