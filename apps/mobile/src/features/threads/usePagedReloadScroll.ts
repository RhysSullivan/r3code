import { useEffect, useRef, type RefObject } from "react";
import type { LegendListRef } from "@legendapp/list/react-native";
import {
  cancelReloadPosition,
  reloadPosition,
  type ReadingPosition,
} from "@t3tools/client-runtime/reload-page";
import {
  reloadPageEntry,
  resolveThreadWorkGroupInitialScroll,
} from "@t3tools/client-runtime/thread-viewport";

type Rows = readonly { readonly id: string }[];

/** One detached lookup at most. Keep normal end following until the row can actually land. */
export function usePagedReloadScroll(input: {
  environmentId: string;
  threadId: string;
  openingPosition?: ReadingPosition;
  rows: Rows;
  listRef: RefObject<LegendListRef | null>;
  ready: boolean;
  superseded: boolean;
  history?: { loading: boolean; error: string | null; onLoadThrough: (id: string) => void };
  syncing?: boolean;
  feed: Rows;
  contentTopInsetOffset: number;
}) {
  const { openingPosition, history } = input;
  const requestedPage = useRef(false);
  const positioning = useRef(false);
  const restoring = openingPosition && !input.superseded && input.ready;
  const target = restoring
    ? resolveThreadWorkGroupInitialScroll(input.rows, openingPosition)
    : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a cached feed may mount before the saved row's history page arrives
  useEffect(() => {
    if (!openingPosition || reloadPosition(input.environmentId, input.threadId) !== openingPosition)
      return;
    if (input.superseded) {
      cancelReloadPosition();
      return;
    }
    if (!restoring || positioning.current) return;
    if (!target) {
      const entry = reloadPageEntry({
        throughEntryId: openingPosition.throughEntryId,
        history,
        syncing: input.syncing,
        requestedPage: requestedPage.current,
        feed: input.feed,
      });
      if (entry && history) {
        requestedPage.current = true;
        history.onLoadThrough(entry);
      }
      return;
    }
    const list = input.listRef.current;
    if (!list) return;
    positioning.current = true;
    void list
      .scrollToIndex({
        index: target.index,
        viewOffset: target.viewOffset - input.contentTopInsetOffset,
        animated: false,
      })
      .then(cancelReloadPosition, cancelReloadPosition);
  }, [input, openingPosition, history, restoring, target]);
  return target !== undefined;
}
