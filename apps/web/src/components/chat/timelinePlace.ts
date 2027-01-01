import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

import { isHTMLElementOfAnyWindow } from "~/lib/ownerWindow";
import { observeResize } from "~/lib/observeResize";
import { resolveTimelineIsAtEnd } from "./MessagesTimeline.logic";
import type { TimelineViewport } from "./timelineViewport";

/** The rows on screen, from the top down, and how far into the content of the chat each is. */
export type TimelinePlace = ReadonlyArray<{
  readonly rowId: string;
  readonly at: number;
  readonly isSeen: boolean;
}>;

const rowsIn = (node: HTMLElement) => node.querySelectorAll<HTMLElement>("[data-timeline-row-id]");

/** With `others`, these rows too where they are mounted, after the ones on screen. */
export function readTimelinePlace(
  list: LegendListRef | null,
  others?: ReadonlySet<string>,
): TimelinePlace {
  const node = (list?.getScrollableNode() ?? null) as EventTarget | null;
  if (!isHTMLElementOfAnyWindow(node)) return [];
  const view = node.getBoundingClientRect();
  const rows = [...rowsIn(node)].flatMap((row) => {
    const { top, bottom, height } = row.getBoundingClientRect();
    const rowId = row.dataset.timelineRowId!;
    const isSeen = bottom > view.top && top < view.bottom;
    return height > 0 && (isSeen || others?.has(rowId))
      ? [{ rowId, isSeen, at: top - view.top + node.scrollTop }]
      : [];
  });
  return rows.sort(
    (left, right) => Number(right.isSeen) - Number(left.isSeen) || left.at - right.at,
  );
}

/**
 * How far most of these rows went, the upper ones where it is a draw. A single row says little: a
 * "Worked for" line moves to the other side of a message once the start of its turn has loaded.
 */
function commonShift(shifts: ReadonlyArray<number>): number | undefined {
  const agreeing = (shift: number) => shifts.filter((other) => Math.abs(other - shift) < 1).length;
  return shifts.reduce<number | undefined>(
    (best, shift) => (best === undefined || agreeing(shift) > agreeing(best) ? shift : best),
    undefined,
  );
}

/** How far each chat was shifted so far, for others who keep something in place in it. */
const shifted = new WeakMap<HTMLElement, number>();
export const timelineShift = (node: HTMLElement): number => shifted.get(node) ?? 0;

/**
 * Makes up for content that shifted by this much, and says how far it got: a chat that has yet to
 * grow around its new rows ends too early for all of it. Whatever the reader's own scrolling is about to
 * add stays. The list hears of it at once: it draws rows for where it believes the view is, and
 * would leave the rest of the view empty for a frame.
 */
export function shiftTimeline(node: HTMLElement, by: number): number {
  const from = node.scrollTop;
  node.scrollBy({ top: by, behavior: "instant" });
  const moved = node.scrollTop - from;
  shifted.set(node, timelineShift(node) + moved);
  node.dispatchEvent(new Event("scroll"));
  return moved;
}

/** Rows that replace others measure in over a few frames, and nothing moves on its own after that. */
const SETTLE_MS = 1_500;
/**
 * The list sizes itself a few frames after its rows. Frames rather than time, as a slow machine takes
 * longer over both. Past that the chat really ends there, and to add the rest later would undo a
 * scroll away from the end.
 */
const GROWING_FRAMES = 20;

/**
 * Keeps what is on screen where it is while the rows around it are replaced, whether the reader
 * scrolls or not: only what the content shifted by is made up for, so theirs is never touched. Gives
 * the place for as long as it does, which is when the list must not anchor anything itself and has
 * to keep these rows mounted.
 */
export function useKeepTimelinePlace(input: {
  /** Where the rows were right before the ones of this render replaced them. */
  readonly replaced: TimelinePlace | null;
  /** Another chat, or another message a chat is opened at, starts without the place of the last one. */
  readonly openingKey: string;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly viewport: TimelineViewport | null;
  /** Older rows are on their way in above the ones on screen. */
  readonly isLoadingAbove: boolean;
}): TimelinePlace | null {
  const { replaced, openingKey, listRef, viewport, isLoadingAbove } = input;
  const [place, setPlace] = useState<TimelinePlace | null>(null);
  const [seen, setSeen] = useState<Pick<typeof input, "replaced" | "openingKey"> | null>(null);
  if (seen?.replaced !== replaced || seen.openingKey !== openingKey) {
    setSeen({ replaced, openingKey });
    if (replaced !== null || seen?.openingKey !== openingKey) {
      setPlace(replaced !== null && replaced.length > 0 ? replaced : null);
    }
  }
  // Older rows can take over the very row the list would hold on to. The place is read as they are
  // asked for, which leaves time to keep its rows mounted. One that is still kept goes on instead.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- where rows are on screen is only known to the DOM
  useLayoutEffect(() => {
    if (place !== null || !isLoadingAbove) return;
    if (resolveTimelineIsAtEnd(listRef.current?.getState?.()) === true) return;
    const now = readTimelinePlace(listRef.current);
    if (now.length > 0) setPlace(now);
  }, [isLoadingAbove, listRef, place]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the native scroll position with rows that the list measures outside React
  useLayoutEffect(() => {
    const list = listRef.current;
    if (place === null || list === null || viewport === null) return;
    const node = viewport.scrollNode;
    /** Where the rows were when a frame last had them all in place. */
    let known = place;
    let isShifting = false;
    /** What the end of the chat cut off the last correction, and where that left the view. */
    let owed: { readonly by: number; readonly top: number } | null = null;
    /** The place it began with, which stays mounted when the reader scrolls on from it. */
    const placed = new Set(place.map(({ rowId }) => rowId));
    // The list reuses its elements for other rows and moves them after, so what this sees can be
    // halfway. Measured against the same rows until the frame ends, it comes out right in the end.
    const keep = (): number => {
      if (isShifting) return 0;
      // The reader moved away from that end. To make up for the rest now would undo their scroll.
      if (owed !== null && (node.scrollTop - owed.top) * Math.sign(owed.by) < -0.5) {
        const { by } = owed;
        known = known.map((row) => ({ ...row, at: row.at + by }));
        owed = null;
      }
      const rows = new Map([...rowsIn(node)].map((row) => [row.dataset.timelineRowId!, row]));
      const offset = node.scrollTop - node.getBoundingClientRect().top;
      const mounted = known.flatMap(({ rowId, at, isSeen }) => {
        const row = rows.get(rowId);
        return row !== undefined && row.offsetHeight > 0
          ? [{ isSeen, by: row.getBoundingClientRect().top + offset - at }]
          : [];
      });
      const seen = mounted.filter(({ isSeen }) => isSeen);
      const shift = commonShift((seen.length > 0 ? seen : mounted).map(({ by }) => by));
      if (shift === undefined) return 0;
      if (Math.abs(shift) < 1) {
        owed = null;
        return 0;
      }
      const release = viewport.holdProgrammaticScroll();
      isShifting = true;
      const moved = shiftTimeline(node, shift);
      isShifting = false;
      requestAnimationFrame(release);
      known = known.map((row) => ({ ...row, at: row.at + moved }));
      const by = shift - moved;
      owed = Math.abs(by) < 1 ? null : { by, top: node.scrollTop };
      return by;
    };
    let short = 0;
    /** From then on it is about what the reader has on screen now. */
    let frame = requestAnimationFrame(function look() {
      frame = requestAnimationFrame(look);
      // A chat that is too short for all of it so far gets the rest once it has grown.
      short = Math.abs(keep()) < 1 ? 0 : short + 1;
      if (short > 0 && short < GROWING_FRAMES) return;
      short = 0;
      const now = readTimelinePlace(list, placed);
      if (now.length > 0) {
        known = now;
        owed = null;
      }
    });
    keep();
    const content = node.firstElementChild;
    const stopResize = observeResize(
      [node, ...(content ? [content, ...content.children] : [])],
      keep,
    );
    const stopSize = list.getState().listen("totalSize", keep);
    // The list places rows by their style, also without a size changing. This runs before the paint.
    const moves = new MutationObserver(keep);
    moves.observe(node, { attributes: true, attributeFilter: ["style"], subtree: true });
    return () => {
      stopResize();
      stopSize();
      moves.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [listRef, place, viewport]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rows measure in over a few frames after they arrive
  useEffect(() => {
    if (place === null || isLoadingAbove) return;
    const timer = setTimeout(() => setPlace(null), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [isLoadingAbove, place]);
  return place;
}
