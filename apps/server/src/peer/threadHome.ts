import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/**
 * The thread in a linked environment that a thread here works for, itself or through the threads
 * above it. That environment has its project, group chats and user. A thread a captain only took
 * over stays this environment's own. `task` is the thread here that was delegated from there.
 */
export const threadHome = Effect.fn("peer.threadHome")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">,
  threadId: ThreadId,
) {
  const seen = new Set<ThreadId>();
  let next: ThreadId | null = threadId;
  while (next !== null && !seen.has(next)) {
    seen.add(next);
    const shell: Effect.Success<ReturnType<typeof threads.getThreadShell>> =
      yield* threads.getThreadShell(next);
    if (shell === null) return undefined;
    const from = shell.delegatedFrom;
    if (from != null && from.takenOver !== true) {
      return { ...from, task: { id: shell.id, linkSession: shell.linkOrigin?.sessionId } };
    }
    next = shell.lineage.relationshipToParent === "subagent" ? shell.lineage.parentThreadId : null;
  }
  return undefined;
});
