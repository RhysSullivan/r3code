import { isCompactionCommandMessage } from "@t3tools/contracts/orchestrationV2";
import { mSource, msg, type M } from "gt-i18n";

import { LIVE_ACTIVITY_ROW_ID, type ThreadFeedEntry } from "./threadFeed.ts";

/**
 * Holds the turn's fold slot while a sent message waits for its run, so the live "Working for"
 * row replaces it in place instead of being inserted.
 */
export interface PendingFoldFeedEntry {
  readonly type: "pending-fold";
  readonly id: string;
  readonly createdAt: string;
  readonly messageId: string;
}

export type PendingTurnEntry =
  | PendingFoldFeedEntry
  | Extract<ThreadFeedEntry, { readonly type: "thinking" }>;

const NO_ROWS: ReadonlyArray<PendingTurnEntry> = [];

/**
 * The rows a starting run will fill, for the end of a feed whose last row is a sent message no
 * run has picked up: the fold slot and the live activity row, under the activity row's own key.
 * The run's rows then replace them in place instead of being inserted. Unchanged rows keep their
 * identity.
 */
export function createPendingTurnRows() {
  let fold: PendingFoldFeedEntry | null = null;
  let activity: Extract<ThreadFeedEntry, { readonly type: "thinking" }> | null = null;
  return (
    message: Parameters<typeof isCompactionCommandMessage>[0] & {
      readonly id: string;
      readonly createdAt: string;
    },
    feed: ReadonlyArray<{ readonly type: string; readonly workingSince?: string | undefined }>,
    options: { readonly acknowledged: boolean; readonly zen: boolean },
    resolve: M = mSource,
  ): ReadonlyArray<PendingTurnEntry> => {
    if (
      isCompactionCommandMessage(message) ||
      feed.some(
        (entry) =>
          (entry.type === "run-fold" && entry.workingSince !== undefined) ||
          entry.type === "thinking",
      )
    ) {
      return NO_ROWS;
    }
    const label = options.acknowledged ? resolve(msg("Starting…")) : resolve(msg("Sending…"));
    if (activity?.createdAt !== message.createdAt || activity.label !== label) {
      activity = {
        type: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: message.createdAt,
        runId: null,
        label,
      };
    }
    if (options.zen) return [activity];
    if (fold?.messageId !== message.id) {
      fold = {
        type: "pending-fold",
        id: `pending-fold:${message.id}`,
        createdAt: message.createdAt,
        messageId: message.id,
      };
    }
    return [fold, activity];
  };
}
