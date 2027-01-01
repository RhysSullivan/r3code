// oxlint-disable effecttsgo/global-date -- Clients call this from React handlers and store snapshots, outside an Effect runtime.
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { OpenedMessage } from "./messageOpenings.ts";
import type { MessageSubject } from "@t3tools/shared/messageSubject";
import { msg } from "gt-i18n";

import {
  messageFoldRunId,
  threadFeedEntryMatchesSource,
  type ThreadFeedEntry,
  type ThreadFeedFoldDisplay,
  type ThreadFeedLatestRun,
} from "./work-log/threadFeed.ts";

// A palette message result opens its thread at that message. The thread
// screen reads the request while it shows that thread, and finishes it once
// the feed is there or the message cannot be found. A request whose thread
// never showed lapses, so a later plain open does not jump, as on web.
const PENDING_JUMP_MS = 30_000;
export interface ThreadMessageJump {
  readonly threadKey: string;
  readonly messageId: MessageId;
  readonly at: number;
  /** Goes elsewhere when the thread no longer has the message. */
  readonly onMissing?: (() => void) | undefined;
  /** It stands in for something better that is gone. */
  readonly isFallback?: boolean;
  /** The one page to show it in, where several show the thread. */
  readonly view?: string | undefined;
  /** What to open the message at, where it is about more. */
  readonly about?: MessageSubject | undefined;
  /** What the row that leads to it knows of it, to show until the thread has loaded. */
  readonly known?: OpenedMessage | undefined;
}
let pending: ThreadMessageJump | null = null;
/** The one a thread on screen waits for, however long its message takes to load. */
let kept: ThreadMessageJump | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function requestThreadMessageJump(
  threadKey: string,
  messageId: MessageId,
  options: Pick<ThreadMessageJump, "onMissing" | "isFallback" | "view" | "about" | "known"> = {},
): void {
  pending = { threadKey, messageId, at: Date.now(), ...options };
  notify();
}

/** The jump this thread still has to make. The same object until another one is asked for. */
export const pendingJumpOf = (threadKey: string, view?: string): ThreadMessageJump | null =>
  pending?.threadKey === threadKey &&
  (pending.view === undefined || view === undefined || pending.view === view) &&
  (pending === kept || Date.now() - pending.at < PENDING_JUMP_MS)
    ? pending
    : null;

/** The message this thread should open at, if a palette pick asked for one. */
export const pendingThreadMessageJump = (threadKey: string, view?: string): MessageId | null =>
  pendingJumpOf(threadKey, view)?.messageId ?? null;

/** The thread shows, so this jump no longer lapses: it ends when it lands or the user moves on. */
export function keepThreadMessageJump(jump: ThreadMessageJump): void {
  if (pending === jump) kept = jump;
}

export function finishThreadMessageJump(threadKey: string): void {
  if (pending?.threadKey !== threadKey) return;
  pending = null;
  kept = null;
  notify();
}

/**
 * Ends a jump whose message is not in the thread, so whoever asked for it can go elsewhere. False
 * if nobody does: then the user has to hear why the chat shows something else.
 */
export function missThreadMessageJump(threadKey: string): boolean {
  const jump = pendingJumpOf(threadKey);
  finishThreadMessageJump(threadKey);
  if (jump === null) return true;
  jump.onMissing?.();
  return jump.onMissing !== undefined;
}

/**
 * A chat is not kept from the user for longer than this while its message is looked for. The search
 * goes on after it, and the chat still goes to the message once it is there.
 */
export const MESSAGE_JUMP_HIDDEN_MS = 3_000;

/** Why a chat does not show the message it was opened for. Only "gone" is worth telling the user. */
export type MissedMessageReason = "gone" | "load";

/** What to say once a message is gone. `isShown` when what the device knows of it shows all the same. */
export const missedMessageText = (isShown = false) =>
  isShown
    ? msg("That message is no longer in this chat. This is what it said.")
    : msg("That message is no longer in this chat.");

export function subscribeThreadMessageJump(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const endListeners = new Set<(threadKey: string) => void>();

/**
 * Takes every page that has this thread open to its end. One that opens later starts there by
 * itself. It is the newer choice, so a jump that is still on its way ends.
 */
export function showThreadEnd(threadKey: string): void {
  finishThreadMessageJump(threadKey);
  for (const listener of endListeners) listener(threadKey);
}

export function onShowThreadEnd(listener: (threadKey: string) => void): () => void {
  endListeners.add(listener);
  return () => {
    endListeners.delete(listener);
  };
}

/**
 * Preferred distance below the visible top of a chat. On a phone, when scrolling
 * that far would leave empty space, the message rests lower instead.
 */
export const MESSAGE_JUMP_REST = 64;

/** Scroll only as far as the content allows. After landing, a taller message or composer
 * can cover the text. Reveal what fits without lifting it just because more rows arrived. */
export function messageJumpDelta({
  start,
  height,
  visible,
  remaining,
  landed,
}: {
  readonly start: number;
  readonly height: number;
  readonly visible: number;
  readonly remaining: number;
  readonly landed: boolean;
}) {
  const delta = Math.min(start - MESSAGE_JUMP_REST, Math.max(0, remaining));
  return landed ? Math.min(delta, Math.max(0, start + height - visible)) : delta;
}

/**
 * Tells the end of a chat from the end of the room below a message it was opened at. What arrives
 * fills that room, and for a moment the message is at the end of the chat without the user having
 * gone there. Following the end from then on would carry it away.
 */
export function createOpenedChatEnd() {
  let room = 0;
  let hasLeft = false;
  return {
    setRoom: (size: number) => {
      room = size;
    },
    /** The message still rests where it was opened. */
    rests: () => {
      hasLeft = false;
    },
    /** Whether the user, who scrolls by themselves, got to the end of the chat. */
    isReached: (isAtEnd: boolean): boolean => {
      if (room > 0) return false;
      if (!isAtEnd) hasLeft = true;
      return isAtEnd && hasLeft;
    },
  };
}

/** What a timeline does next to show the message or tool item a jump names. */
export function threadMessageJumpStep(input: {
  readonly sourceId: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly presented: ReadonlyArray<ThreadFeedEntry>;
  readonly latestRun: ThreadFeedLatestRun | null;
  /** The settings `presented` was built with. */
  readonly display: ThreadFeedFoldDisplay;
}) {
  const { sourceId, feed, presented, latestRun, display } = input;
  const entry = presented.find((row) => threadFeedEntryMatchesSource(row, sourceId));
  if (entry) return { _tag: "show", entry } as const;
  if (!feed.some((row) => threadFeedEntryMatchesSource(row, sourceId))) {
    return { _tag: "load" } as const;
  }
  const runId = messageFoldRunId(feed, sourceId, presented, latestRun, display);
  const fold = presented.find(
    (row): row is Extract<ThreadFeedEntry, { type: "run-fold" }> =>
      row.type === "run-fold" && row.runId === runId && !row.expanded,
  );
  return fold ? ({ _tag: "unfold", fold } as const) : ({ _tag: "hidden" } as const);
}
