import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { TopicProjectRecord } from "./TopicProjectStore.ts";

/**
 * The name of the project a thread is from. One that works for another thread is from that one's,
 * as when it gets its project's context. For one started on a linked machine, whose projects are not
 * known here, the title of the chat that started it stands in.
 */
export const projectNameOf = Effect.fn("TopicProjects.projectNameOf")(function* (
  threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadShell">,
  records: ReadonlyArray<TopicProjectRecord>,
  thread: Pick<OrchestrationV2ThreadShell, "id" | "lineage" | "delegatedFrom">,
) {
  const holding = (threadId: ThreadId) =>
    records.find(
      ({ coordinatorThreadId, threadIds }) =>
        coordinatorThreadId === threadId || threadIds.includes(threadId),
    )?.name;
  const seen = new Set<ThreadId>();
  let current: typeof thread | null = thread;
  while (current !== null && !seen.has(current.id)) {
    const name = holding(current.id);
    if (name !== undefined) return name;
    seen.add(current.id);
    const { lineage, delegatedFrom }: typeof thread = current;
    if (delegatedFrom != null && delegatedFrom.takenOver !== true) {
      return holding(delegatedFrom.threadId) ?? delegatedFrom.title;
    }
    if (lineage.relationshipToParent !== "subagent" || lineage.parentThreadId === null) break;
    current = yield* threads
      .getThreadShell(lineage.parentThreadId)
      .pipe(Effect.orElseSucceed(() => null));
  }
  return undefined;
});
