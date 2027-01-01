import type { LegendListRef } from "@legendapp/list/react-native";
import {
  type TopicProjectArrangement,
  type TopicProjectDrop,
  topicProjectDropAt,
  type TopicProjectMove,
  type TopicProjectRow,
} from "@t3tools/client-runtime/topic-project-tree";
import * as Haptics from "expo-haptics";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useSharedValue } from "react-native-reanimated";

import { topicProjectScrollStep } from "./topicProjectDrag";

/** The list around the projects, which scrolls while a project is held at its edge. */
export interface TopicProjectScroller {
  readonly listRef: RefObject<LegendListRef | null>;
  /** What bars cover at the list's ends. */
  readonly topInset: number;
  readonly bottomInset: number;
}

interface Drag {
  /** The rows as they were picked up: a list that changes underneath would move the finger's row. */
  readonly rows: ReadonlyArray<TopicProjectRow>;
  readonly dragged: TopicProjectRow;
  readonly drop: TopicProjectDrop | null;
}

interface Session {
  readonly arrangement: TopicProjectArrangement;
  readonly rows: ReadonlyArray<TopicProjectRow>;
  readonly dragged: TopicProjectRow;
  readonly heights: ReadonlyArray<number>;
  /** Where the finger went down, from the top of the first row. */
  readonly startY: number;
  readonly startOffset: number;
  viewport: { readonly top: number; readonly bottom: number } | null;
  fingerY: number;
  translation: number;
  scrolled: number;
  hasMoved: boolean;
  drop: TopicProjectDrop | null;
  frame: number | null;
  frameAt: number;
}

/** A finger that only rests on a row trembles this much. */
const HOLD_SLOP = 8;

const isSameDrop = (one: TopicProjectDrop | null, other: TopicProjectDrop | null) =>
  one?.rowKey === other?.rowKey && one?.where === other?.where;
const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

/** One held project at a time: where it is, where it would go, and scrolling at the edges. */
export function useTopicProjectDrag(input: {
  readonly arrangement: TopicProjectArrangement;
  readonly rows: ReadonlyArray<TopicProjectRow>;
  readonly canNest: boolean;
  readonly scroller: TopicProjectScroller;
  readonly onDrop: (move: TopicProjectMove) => void;
  /** Held and let go in place. */
  readonly onHold: (row: TopicProjectRow) => void;
}) {
  const { scroller } = input;
  const [drag, setDrag] = useState<Drag | null>(null);
  // Remounts dropped rows, so the new order and the cleared offsets show in the same frame.
  const [drops, setDrops] = useState(0);
  const translation = useSharedValue(0);
  const heightsRef = useRef(new Map<string, number>());
  const sessionRef = useRef<Session | null>(null);

  const stop = () => {
    const session = sessionRef.current;
    if (session !== null && session.frame !== null) cancelAnimationFrame(session.frame);
    sessionRef.current = null;
    return session;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops edge scrolling when the list leaves the screen mid-drag
  useEffect(
    () => () => {
      const frame = sessionRef.current?.frame ?? null;
      if (frame !== null) cancelAnimationFrame(frame);
      sessionRef.current = null;
    },
    [],
  );

  const place = (session: Session) => {
    const { heights, rows, dragged } = session;
    const from = rows.indexOf(dragged);
    const above = sum(heights.slice(0, from));
    const below = sum(heights.slice(from + 1));
    const shift = Math.max(-above, Math.min(below, session.translation + session.scrolled));
    translation.value = shift;
    session.hasMoved = session.hasMoved || Math.abs(shift) > HOLD_SLOP;
    const drop = session.hasMoved
      ? topicProjectDropAt({
          arrangement: session.arrangement,
          rows,
          heights,
          dragged,
          y: session.startY + shift,
          canNest: input.canNest,
        })
      : null;
    if (!isSameDrop(drop, session.drop)) {
      session.drop = drop;
      setDrag((current) => current && { ...current, drop });
      if (drop !== null) void Haptics.selectionAsync();
    }
    return { above: above + shift, below: below - shift };
  };
  const scrollBy = (session: Session, elapsed: number) => {
    const room = place(session);
    if (session.viewport === null) return 0;
    const step = topicProjectScrollStep(session.fingerY, session.viewport, elapsed);
    // Past the first or last project there is nowhere left to drop it.
    return step < 0 ? Math.max(step, -room.above) : Math.min(step, room.below);
  };
  const tick = (now: number) => {
    const session = sessionRef.current;
    if (session === null) return;
    const step = scrollBy(session, Math.min(now - session.frameAt, 32));
    session.frame = null;
    if (step === 0) return;
    session.scrolled += step;
    session.frameAt = now;
    void scroller.listRef.current?.scrollToOffset({
      offset: session.startOffset + session.scrolled,
      animated: false,
    });
    place(session);
    session.frame = requestAnimationFrame(tick);
  };
  const follow = (session: Session) => {
    if (session.frame !== null || scrollBy(session, 1) === 0) return;
    session.frameAt = performance.now();
    session.frame = requestAnimationFrame(tick);
  };

  return {
    rows: drag?.rows ?? input.rows,
    drag,
    drops,
    translation,
    onHeight: (key: string, height: number) => void heightsRef.current.set(key, height),
    /** `fingerY` is on the screen, `rowY` from the top of the row. */
    onStart: (key: string, fingerY: number, rowY: number) => {
      const { rows, arrangement } = input;
      const dragged = rows.find((row) => row.key === key);
      if (dragged === undefined || sessionRef.current !== null) return;
      const heights = rows.map((row) => heightsRef.current.get(row.key) ?? 0);
      const session: Session = {
        arrangement,
        rows,
        dragged,
        heights,
        startY: sum(heights.slice(0, rows.indexOf(dragged))) + rowY,
        startOffset: scroller.listRef.current?.getState().scroll ?? 0,
        viewport: null,
        fingerY,
        translation: 0,
        scrolled: 0,
        hasMoved: false,
        drop: null,
        frame: null,
        frameAt: 0,
      };
      sessionRef.current = session;
      translation.value = 0;
      setDrag({ rows, dragged, drop: null });
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      scroller.listRef.current
        ?.getNativeScrollRef()
        ?.measureInWindow((_x: number, y: number, _width: number, height: number) => {
          session.viewport = {
            top: y + scroller.topInset,
            bottom: y + height - scroller.bottomInset,
          };
        });
    },
    onMove: (moved: number, fingerY: number) => {
      const session = sessionRef.current;
      if (session === null) return;
      session.translation = moved;
      session.fingerY = fingerY;
      follow(session);
    },
    onEnd: (cancelled: boolean) => {
      // A press that never became a drag ends here too.
      const session = stop();
      if (session === null) return;
      setDrag(null);
      setDrops((count) => count + 1);
      if (cancelled) return;
      if (!session.hasMoved) input.onHold(session.dragged);
      else if (session.drop !== null) input.onDrop(session.drop.move);
    },
  };
}
