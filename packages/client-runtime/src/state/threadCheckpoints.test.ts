import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Checkpoint } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { latestThreadCheckpointTime } from "./threadCheckpoints.ts";

function checkpoint(
  run: string,
  overrides: Partial<OrchestrationV2Checkpoint> = {},
): OrchestrationV2Checkpoint {
  return {
    id: CheckpointId.make(`checkpoint-${run}`),
    threadId: ThreadId.make("thread"),
    scopeId: CheckpointScopeId.make("scope"),
    runId: RunId.make(run),
    nodeId: NodeId.make(`node-${run}`),
    parentCheckpointId: null,
    ordinalWithinScope: 1,
    appRunOrdinal: 1,
    ref: CheckpointRef.make(`ref-${run}`),
    status: "ready",
    files: [],
    capturedAt: DateTime.makeUnsafe("2026-10-26T09:30:00.123+11:00"),
    ...overrides,
  };
}

describe("latestThreadCheckpointTime", () => {
  it.each(["error", "missing", "ready"] as const)(
    "uses the last %s turn's time, ignoring stale and unscoped checkpoints",
    (status) => {
      const later = DateTime.makeUnsafe("2026-10-27T00:00:00.000Z");
      const skipped = [
        checkpoint("no-ordinal", { appRunOrdinal: null, capturedAt: later }),
        checkpoint("reverted", { status: "stale", capturedAt: later }),
        checkpoint("no-run", { runId: null, capturedAt: later }),
      ];
      const checkpoints = [
        checkpoint("old", { capturedAt: DateTime.makeUnsafe("2026-10-24T00:00:00.000Z") }),
        checkpoint("latest", { status }),
        ...skipped,
      ];
      expect(latestThreadCheckpointTime({ checkpoints })).toBe("2026-10-25T22:30:00.123Z");
      expect(latestThreadCheckpointTime({ checkpoints: skipped })).toBeNull();
    },
  );
});
