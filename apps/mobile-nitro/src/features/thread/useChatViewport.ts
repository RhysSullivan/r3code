import {
  cancelReloadPosition,
  registerReloadReader,
  reloadPosition,
  subscribeReloadPosition,
} from "@t3tools/client-runtime/reload-page";
import { useSyncExternalStore, useCallback, useEffect, useRef, useState } from "react";
import type { ListDataSource, ListJump, ListViewport } from "nitro-ui-renderer";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  captureReadingPosition,
  resolveThreadWorkGroupInitialScroll,
  reloadPageEntry,
  beginNewChatPull,
  updateNewChatPull,
  type NewChatPull,
  observeSeenMessages,
} from "@t3tools/client-runtime/thread-viewport";
import { onUserTouch, reportSeen, wasTouchWithin } from "../notifications/userPresence.ts";
import { nativeUpdates } from "../updates/nativeUpdates.ts";
import { markReadAloudUserScroll, readAloudFeedScrolled } from "../read-aloud/readAloudFollow.ts";
import { messagesInFront } from "./messagesInFront.ts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  historyGapSeamsByRow,
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryGapSeam,
  type ThreadHistoryAutoLoadState,
} from "@t3tools/client-runtime/state/threads";
import {
  feedEntryHistoryEndOrdinal,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { currentAppState } from "../../platform/deviceSignals.ts";
import { beginNewChat } from "../../state/newChat.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import type { TimelineRows } from "./ThreadScreen.tsx";

export function useChatViewport(input: {
  preview: boolean;
  obscured: boolean;
  threadRef: ScopedThreadRef;
  focused: boolean;
  hasMoreHistory: boolean;
  gaps?: readonly ThreadHistoryGapSeam[];
  historyLoading: boolean;
  historyError: unknown;
  syncingMessages: boolean;
  suppressed: boolean;
  rows: ListDataSource<TimelineRows>;
  setMoving: (value: boolean) => void;
  leaveJump: (end: boolean) => void;
  setJumpAnchor: (value: ListJump | null) => void;
}) {
  const {
    threadRef,
    focused,
    rows,
    hasMoreHistory,
    gaps,
    historyLoading,
    historyError,
    suppressed,
  } = input;
  const { environmentId, threadId } = threadRef;
  const viewport = useRef<ListViewport | null>(null);
  const { obscured } = input;
  const pulling = useRef<NewChatPull>("idle");
  const dragging = useRef(false);
  const [pullHint, setHint] = useState<"visible" | "armed" | null>(null);
  const pages = useRef<ThreadHistoryAutoLoadState>(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE);
  const leading = useRef<string | null>(null);
  const seams = useRef<ReadonlyMap<string | null, readonly string[]>>(new Map());
  const { preview, syncingMessages, setJumpAnchor } = input;
  const position = useSyncExternalStore(subscribeReloadPosition, () =>
    focused && !preview ? reloadPosition(environmentId, threadId) : undefined,
  );
  const requestedPage = useRef(false);
  const restoring = useRef(false);
  const displayed = useRef<readonly ThreadFeedEntry[]>([]);
  useEffect(() => {
    if (!focused || preview) return;
    return registerReloadReader({
      ...threadRef,
      read: () => {
        const view = viewport.current;
        if (!view) return;
        const first = view.rows.find(
          (row) =>
            row.y + row.height > view.top &&
            displayed.current.some((entry) => entry.id === row.key),
        );
        if (!first) return;
        return captureReadingPosition({
          getState: () => ({
            data: displayed.current,
            isAtEnd: view.bottom >= view.contentHeight - 1,
            isFollowingEnd: view.pinned,
          }),
          anchorVisibleContent: () => ({ key: first.key, offset: view.top - first.y }),
        });
      },
    });
  }, [focused, preview, threadRef]);
  const recordFeed = useCallback(
    (feed: readonly ThreadFeedEntry[], presented: readonly ThreadFeedEntry[]) => {
      displayed.current = presented;
      leading.current = feed[0]?.id ?? null;
      seams.current = historyGapSeamsByRow(gaps, presented, feedEntryHistoryEndOrdinal, (row) =>
        row.type === "run-fold" && !row.expanded ? row.runId : undefined,
      );
      if (!position || reloadPosition(environmentId, threadId) !== position) return;
      if (suppressed) {
        cancelReloadPosition();
        return;
      }
      if (restoring.current) return;
      const target = resolveThreadWorkGroupInitialScroll(presented, position);
      if (target) {
        restoring.current = true;
        // Negative ids distinguish this handoff from a newer tap.
        setJumpAnchor({ id: -1, key: position.rowId, offset: -target.viewOffset, hold: true });
        return;
      }
      const entry = reloadPageEntry({
        throughEntryId: position.throughEntryId,
        history: { loading: historyLoading, error: historyError ? String(historyError) : null },
        syncing: syncingMessages || !feed.length,
        requestedPage: requestedPage.current,
        feed,
      });
      if (entry) {
        requestedPage.current = true;
        void runAtomCommand(appAtomRegistry, threadEnvironment.loadEarlierHistory, {
          environmentId,
          input: { threadId, throughEntryId: entry, detach: true },
        });
      }
    },
    [
      gaps,
      position,
      environmentId,
      threadId,
      suppressed,
      syncingMessages,
      historyLoading,
      historyError,
      setJumpAnchor,
    ],
  );

  useEffect(() => {
    if (!focused || obscured) return;
    return observeSeenMessages({
      onUserTouch,
      wasTouchWithin,
      inFront: () => {
        const view = viewport.current;
        // A picture, a file or the camera lies over the chat without taking its focus.
        const isCovered = nativeUpdates()?.isPresenting() === true;
        return currentAppState() === "active" && view && !isCovered
          ? messagesInFront(view, (index) => {
              const row = index < rows.itemCount ? rows.getItem(index) : undefined;
              return row?.data && "entry" in row.data ? row.data.entry : undefined;
            })
          : [];
      },
      card: () =>
        appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(threadRef))?.source
          .pendingRuntimeRequest?.id,
      onSeen: (ids) => reportSeen(threadRef, ids),
    });
  }, [focused, obscured, threadRef, rows]);

  const dispatch = useCallback(
    (view: ListViewport, type: "sync" | "scroll" | "intent-up" | "layout-settled") => {
      if (!focused || (!hasMoreHistory && !seams.current.size && pages.current.phase === "idle"))
        return;
      const next = transitionThreadHistoryAutoLoad(pages.current, {
        type,
        viewport: {
          scrollOffset: Math.max(0, view.top),
          contentSize: view.contentHeight,
          viewportSize: view.bottom - view.top,
          timestampMs: performance.now(),
          suppressed,
        },
        boundary: {
          hasMoreHistory,
          loading: historyLoading,
          error: historyError ? String(historyError) : null,
          leadingItemId: leading.current,
          gaps: [...seams.current].flatMap(([key, ids]) => {
            const offset =
              key === null ? view.contentHeight : view.rows.find((row) => row.key === key)?.y;
            return ids.map((seamItemId) => ({ seamItemId, offset: offset ?? Number.NaN }));
          }),
        },
      });
      pages.current = next.state;
      if (next.effect?.type === "load") {
        const target = next.effect.target;
        void runAtomCommand(appAtomRegistry, threadEnvironment.loadEarlierHistory, {
          environmentId,
          input: {
            threadId,
            ...(target.kind === "gap" ? { gapSeamItemId: target.seamItemId } : {}),
          },
        });
      }
    },
    [focused, hasMoreHistory, suppressed, historyLoading, historyError, environmentId, threadId],
  );
  useEffect(() => {
    if (viewport.current) dispatch(viewport.current, "sync");
    const frame = requestAnimationFrame(() => {
      if (viewport.current && pages.current.phase === "settling")
        dispatch(viewport.current, "layout-settled");
    });
    return () => cancelAnimationFrame(frame);
  }, [dispatch]);
  const setPull = (state: NewChatPull) => {
    if (state === pulling.current) return;
    pulling.current = state;
    if (state === "armed") impactHaptic();
    setHint(state === "armed" || state === "visible" ? state : null);
  };
  const onView = (view: ListViewport) => {
    viewport.current = view;
    readAloudFeedScrolled();
    if (!focused) return;
    const { phase } = view;
    // A chat shorter than the screen rests at the composer, with its top below the header.
    const top = view.top - Math.min(0, view.contentHeight - (view.bottom - view.top));
    if (
      position &&
      (phase === "drag" || phase === "end" || view.jumpId === -1) &&
      reloadPosition(environmentId, threadId) === position
    )
      cancelReloadPosition();
    const canPull =
      !preview &&
      !hasMoreHistory &&
      !historyLoading &&
      !historyError &&
      !suppressed &&
      !gaps?.length &&
      !input.syncingMessages;
    if (phase === "drag") {
      dragging.current = true;
      input.setMoving(true);
      input.leaveJump(false);
      markReadAloudUserScroll();
      setPull(canPull ? beginNewChatPull(top, view.keyboardVisible) : "idle");
    }
    if (phase === "scroll" && dragging.current) {
      setPull(canPull ? updateNewChatPull(pulling.current, top) : "idle");
    }
    if (phase === "release") {
      const armed = canPull && updateNewChatPull(pulling.current, top) === "armed";
      setPull("idle");
      if (armed) {
        beginNewChat();
        openNewChatWithDraft();
      }
    }
    if (phase === "end" || (phase === "idle" && dragging.current && view.pinned))
      input.leaveJump(true);
    if (phase === "idle" || phase === "end") {
      input.setMoving(false);
      dragging.current = false;
      setPull("idle");
    }
    if (phase === "scroll" || phase === "layout")
      dispatch(
        view,
        phase === "layout" ? "sync" : dragging.current && top < -1 ? "intent-up" : "scroll",
      );
  };
  return { onView, recordFeed, pullHint, viewport };
}
