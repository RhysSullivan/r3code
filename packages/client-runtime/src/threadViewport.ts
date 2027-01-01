import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MessageOpening } from "./messageOpenings.ts";
import { openingFromRow } from "./messageOpenings.ts";
import { isInFront, watchSeenMessages } from "./seenMessages.ts";
import type { ThreadMessageJump } from "./threadMessageJump.ts";
import type { M } from "gt-i18n";
import {
  nextThreadAnnouncement,
  type ThreadAnnouncementMemory,
  type ThreadActivitySnapshot,
} from "./state/threadActivityAnnouncement.ts";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";

export interface ThreadActivityInput {
  readonly approvalRequestId: string | null;
  readonly userInputRequestId: string | null;
  /** The thread shell's pending request, which secret and link cards have only there. */
  readonly shellRequestId: string | null;
  readonly shellPendingUserInput: boolean;
  readonly working: boolean;
  readonly run: { readonly runId: RunId; readonly status: OrchestrationV2RunStatus } | null;
}

interface ThreadActivityMemory {
  readonly snapshot: ThreadActivitySnapshot;
  /** Requests the thread screen has shown as a card. */
  readonly cardRequestIds: ReadonlySet<string>;
}

/** What the open thread's screen reader status follows, from the same sources the thread screen shows. */
function nextThreadActivitySnapshot(
  previous: ThreadActivityMemory | null,
  input: ThreadActivityInput,
): ThreadActivityMemory {
  const { approvalRequestId, userInputRequestId, shellRequestId } = input;
  const cardRequestId = approvalRequestId ?? userInputRequestId;
  const seen = previous?.cardRequestIds ?? new Set<string>();
  // A card leaves as soon as it is answered, before the shell; a shell request the card
  // already showed is that answered one, so the request stays the one last announced.
  // Secret and link requests never show as a card and come from the shell alone.
  const requestId =
    cardRequestId ??
    (shellRequestId !== null && seen.has(shellRequestId)
      ? (previous?.snapshot.requestId ?? null)
      : shellRequestId);
  return {
    snapshot: {
      status:
        approvalRequestId !== null
          ? "approval"
          : userInputRequestId !== null || input.shellPendingUserInput
            ? "input"
            : input.working
              ? "working"
              : "idle",
      requestId,
      runId: input.run?.runId ?? null,
      runStatus: input.run?.status ?? null,
    },
    cardRequestIds:
      cardRequestId === null || seen.has(cardRequestId) ? seen : new Set([...seen, cardRequestId]),
  };
}

/** Geometry of a vertical list. Both the row edges and the viewport are in content coordinates. */
interface RowPositions {
  readonly start: number;
  readonly end: number;
  readonly positionAtIndex: (index: number) => number;
  readonly sizeAtIndex: (index: number) => number;
}
interface ListState extends RowPositions {
  readonly data: ReadonlyArray<{
    readonly id: string;
    readonly type: string;
    readonly itemId?: string;
  }>;
  readonly scroll: number;
  readonly scrollLength: number;
}
interface ReadingList {
  getState(): Pick<ListState, "data"> & {
    readonly isAtEnd: boolean;
    readonly isFollowingEnd: boolean;
  };
  anchorVisibleContent(options: { hold: false }): { key: string; offset: number } | undefined;
}
/** The ids of the messages in view, between what covers the top and the end of the feed. */
export function messagesInFront(
  state: ListState,
  around: { readonly header: number; readonly top: number; readonly bottom: number },
): ReadonlyArray<string> {
  const view = {
    top: state.scroll + around.top,
    bottom: state.scroll + state.scrollLength - around.bottom,
  };
  const rows = state.data;
  return rows.slice(Math.max(0, state.start), state.end + 1).flatMap((row, offset) => {
    const id =
      row.type === "message"
        ? row.id
        : row.type === "sent-message" || row.type === "html-render"
          ? row.itemId
          : undefined;
    const index = Math.max(0, state.start) + offset;
    const top = around.header + state.positionAtIndex(index);
    return id !== undefined && isInFront({ top, bottom: top + state.sizeAtIndex(index) }, view)
      ? [id]
      : [];
  });
}
export interface ThreadWorkGroupScrollPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
}

export function resolveThreadWorkGroupInitialScroll(
  rows: ReadonlyArray<{ readonly id: string }>,
  position: Pick<ThreadWorkGroupScrollPosition, "rowId" | "offsetWithinRow"> | undefined,
) {
  const index = position ? rows.findIndex((row) => row.id === position.rowId) : -1;
  return index >= 0 && position ? { index, viewOffset: -position.offsetWithinRow } : undefined;
}

export function resolveThreadFeedSubmissionAnchor<AnchorId>(input: {
  readonly currentAnchorMessageId: AnchorId | null;
  readonly submittedMessageId: AnchorId;
  readonly hasStartedTurn: boolean;
  readonly hasUserMessage: boolean;
  readonly queuedMessageCount: number;
  readonly deliveryDeferred: boolean;
}): AnchorId | null {
  // Keeping the first message's anchor holds a short thread in place; a follow-up never anchors.
  if (input.currentAnchorMessageId !== null) {
    return input.currentAnchorMessageId;
  }

  if (input.deliveryDeferred || input.hasStartedTurn || input.hasUserMessage) {
    return null;
  }

  return input.queuedMessageCount > 0 ? null : input.submittedMessageId;
}

export interface ThreadFeedReflowAnchor {
  readonly key: string;
  /** How far into the row the reading line falls, as a fraction of its height. */
  readonly ratio: number;
  readonly size: number;
}

/** The visible row under the reading line (in item positions) and the line's place in it. */
export function resolveThreadFeedReflowAnchor(
  rows: ReadonlyArray<{ readonly id: string }>,
  state: RowPositions,
  readingLine: number,
): ThreadFeedReflowAnchor | undefined {
  for (let index = state.start; index <= state.end; index++) {
    const row = rows[index];
    const position = state.positionAtIndex(index);
    const size = state.sizeAtIndex(index);
    if (!row || position === undefined || !size) continue;
    if (readingLine >= position && readingLine < position + size) {
      return { key: row.id, ratio: (readingLine - position) / size, size };
    }
  }
  return undefined;
}

/** Synthetic rows (folds) are list keys, not server history cursors.
 * Use a neighboring message to fetch the page, then find the exact row again. */
export function captureReadingPosition(list: ReadingList | null) {
  const state = list?.getState();
  if (!list || !state || state.isAtEnd || state.isFollowingEnd) return;
  const anchor = list.anchorVisibleContent({ hold: false });
  if (!anchor) return;
  const rows: readonly { id: string; type: string }[] = state.data;
  const index = rows.findIndex((row) => row.id === anchor.key);
  if (index < 0) return;
  for (let distance = 0; distance < rows.length; distance++) {
    for (const row of [rows[index - distance], rows[index + distance]]) {
      if (row?.type === "message") {
        return { rowId: anchor.key, offsetWithinRow: anchor.offset, throughEntryId: row.id };
      }
    }
  }
  return { rowId: anchor.key, offsetWithinRow: anchor.offset };
}
export type NewChatPull = "idle" | "tracking" | "visible" | "armed";

// Start only at the beginning of history. A long scroll that happens to bounce at the top
// or a swipe to dismiss the keyboard must never switch conversations.
export function beginNewChatPull(offset: number, keyboardVisible: boolean): NewChatPull {
  return !keyboardVisible && Math.abs(offset) <= 8 ? "tracking" : "idle";
}

export function updateNewChatPull(state: NewChatPull, offset: number): NewChatPull {
  if (state === "idle" || offset > 8) return "idle";
  if (offset <= -84) return "armed";
  return offset <= -40 ? "visible" : "tracking";
}
export const THREAD_FEED_MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: { dataChange: true, itemLayout: true, layout: true },
} as const;

// Re-arm end following only at the end itself: a release short of it, such as pulling to
// load earlier activity, must not snap back to the end.
export const THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD = 0;

/**
 * Swiping the keyboard away from the end scrolls the feed by the swipe, which leaves its last rows
 * resting under the floating composer. Return to the end while only what the composer covers is
 * hidden; a longer swipe is someone reading back.
 */
export function restsUnderComposer(distanceFromEnd: number, composerInset: number): boolean {
  return distanceFromEnd > 1 && distanceFromEnd <= composerInset;
}

/** Keep a saved page until the live one covers it and can take over without moving a reader. */
export function openedMessagePage(input: {
  threadId: ThreadId;
  jump: ThreadMessageJump | null;
  pendingJump: ThreadMessageJump | null;
  kept?: MessageOpening | undefined;
  isOwned: boolean;
  isLeft: boolean;
  isLoaded: boolean;
  isEnough: boolean;
  isMoving: boolean;
  showsOwnRows: boolean;
  askedFor: ThreadMessageJump | null;
}) {
  const {
    threadId,
    jump,
    pendingJump,
    kept,
    isOwned,
    isLeft,
    isLoaded,
    isEnough,
    isMoving,
    showsOwnRows,
    askedFor,
  } = input;
  const isShort = isLoaded && !isOwned && !isEnough && askedFor !== jump;
  return {
    asksFor: isShort ? jump : null,
    takesOver: isLoaded && !isShort && !isMoving && !isOwned ? jump : null,
    jump: isOwned && pendingJump === null ? null : jump,
    rows:
      jump !== null && !isOwned && !isLeft && showsOwnRows
        ? ((kept ?? (jump.known ? openingFromRow(threadId, jump.known) : undefined))?.rows ?? null)
        : null,
  };
}

/** Request the detached page at most once, and only while it still lacks the anchor message. */
export function reloadPageEntry(input: {
  throughEntryId?: string | undefined;
  history?: { loading: boolean; error: string | null } | undefined;
  syncing?: boolean | undefined;
  requestedPage: boolean;
  feed: readonly { readonly id: string }[];
}) {
  const { throughEntryId: entry, history, syncing, requestedPage, feed } = input;
  return entry &&
    history &&
    !syncing &&
    !history.loading &&
    !history.error &&
    !requestedPage &&
    !feed.some((row) => row.id === entry)
    ? entry
    : undefined;
}

/** Include a pending card only on a visible page, during a recent interaction. */
export function observeSeenMessages(input: {
  inFront: () => ReadonlyArray<string>;
  card: () => string | undefined;
  onSeen: (ids: ReadonlyArray<string>) => void;
  onUserTouch: (listener: () => void) => () => void;
  wasTouchWithin: (ms: number) => boolean;
}) {
  const watch = watchSeenMessages({
    inFront: () => {
      const messages = input.inFront();
      if (messages.length === 0) return messages;
      const card = input.card();
      return card === undefined ? messages : [...messages, card];
    },
    onSeen: input.onSeen,
  });
  const stopTouches = input.onUserTouch(watch.onInput);
  if (input.wasTouchWithin(3000)) watch.onInput();
  return () => {
    stopTouches();
    watch.stop();
  };
}

export function createThreadStatusSpeaker() {
  let memory: {
    key: string;
    activity: ThreadActivityMemory;
    announcement: ThreadAnnouncementMemory;
  } | null = null;
  return (
    input: ThreadActivityInput & {
      key: string | null;
      subject: string | null;
      detailBehind: boolean;
    },
    resolve: M,
  ) => {
    const { key, subject, detailBehind } = input;
    if (key === null) {
      memory = null;
      return null;
    }
    if (detailBehind) return null;
    const previous = memory?.key === key ? memory : null;
    const activity = nextThreadActivitySnapshot(previous?.activity ?? null, input);
    const next = nextThreadAnnouncement(previous?.announcement ?? null, activity.snapshot, resolve);
    memory = { key, activity, announcement: next.memory };
    return next.announcement === null || subject === null
      ? next.announcement
      : `${next.announcement}: ${subject}`;
  };
}
