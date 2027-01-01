import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { repositoryCheckpointScopeIds } from "./threadRepositories.ts";

export function findRevertCheckpoint(
  projection:
    | Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes">
    | null
    | undefined,
  turnCount: number | undefined,
) {
  if (projection == null || turnCount === undefined) return undefined;
  const repositories = repositoryCheckpointScopeIds(projection.checkpointScopes);
  return projection.checkpoints.findLast(
    (checkpoint) =>
      !repositories.has(checkpoint.scopeId) &&
      checkpoint.status !== "stale" &&
      (checkpoint.appRunOrdinal === turnCount ||
        (checkpoint.appRunOrdinal === null &&
          checkpoint.ordinalWithinScope === turnCount &&
          (turnCount === 0 || checkpoint.conversationOnly === true))),
  );
}

export function latestThreadCheckpointTime(
  projection: Pick<OrchestrationV2ThreadProjection, "checkpoints"> | null,
): string | null {
  const latest = projection?.checkpoints.findLast(
    (checkpoint) =>
      checkpoint.appRunOrdinal !== null &&
      checkpoint.runId !== null &&
      checkpoint.status !== "stale",
  );
  return latest === undefined ? null : DateTime.formatIso(latest.capturedAt);
}
