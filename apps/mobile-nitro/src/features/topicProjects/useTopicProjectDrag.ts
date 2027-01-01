import {
  type TopicProjectArrangement,
  type TopicProjectDrop,
  topicProjectDropAt,
  type TopicProjectMove,
  type TopicProjectRow,
} from "@t3tools/client-runtime/topic-project-tree";
import { useRef, useState } from "react";
import type { ViewRef } from "nitro-ui-renderer";

interface Drag {
  /** The rows as they were picked up: a list that changes underneath would move the finger's row. */
  readonly rows: ReadonlyArray<TopicProjectRow>;
  readonly dragged: TopicProjectRow;
  /** Where the dragged row was, from the top of the first one. */
  readonly top: number;
  readonly drop: TopicProjectDrop | null;
}

interface Session {
  readonly arrangement: TopicProjectArrangement;
  readonly rows: ReadonlyArray<TopicProjectRow>;
  readonly dragged: TopicProjectRow;
  readonly heights: ReadonlyArray<number>;
  /** Where the finger went down, from the top of the first row. */
  readonly startY: number;
  distance: number;
  hasMoved: boolean;
  drop: TopicProjectDrop | null;
}

/** A finger that only rests on a row trembles this much. */
const HOLD_SLOP = 8;
/** Aside once it moves, or it would hide the row it is about to go into. */
const ASIDE = 28;

const isSameDrop = (one: TopicProjectDrop | null, other: TopicProjectDrop | null) =>
  one?.rowKey === other?.rowKey && one?.where === other?.where;
const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

/** One held project at a time: where it is and where it would go. `HoldDrag` follows the finger. */
export function useTopicProjectDrag(input: {
  readonly arrangement: TopicProjectArrangement;
  readonly rows: ReadonlyArray<TopicProjectRow>;
  readonly canNest: boolean;
  readonly onDrop: (move: TopicProjectMove) => void;
  /** Held and let go in place. */
  readonly onHold: (row: TopicProjectRow) => void;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const views = useRef(new Map<string, ViewRef>());
  const lifted = useRef<ViewRef | null>(null);
  const session = useRef<Session | null>(null);

  const place = () => {
    const distance = session.current?.distance ?? 0;
    if (lifted.current === null) return;
    lifted.current.setTranslation(distance === 0 ? 0 : ASIDE, distance, 0);
    lifted.current.opacity = distance === 0 ? 1 : 0.75;
  };

  return {
    rows: drag?.rows ?? input.rows,
    drag,
    rowRef: (key: string) => (view: ViewRef | null) => {
      if (view === null) return;
      views.current.set(key, view);
      return () => {
        if (views.current.get(key) === view) views.current.delete(key);
      };
    },
    /** The copy of the held row that moves, drawn over all others. */
    liftedRef: (view: ViewRef | null) => {
      lifted.current = view;
      place();
    },
    /** `rowY` is from the top of the row. */
    onStart: (key: string, rowY: number) => {
      const { rows, arrangement } = input;
      const from = rows.findIndex((row) => row.key === key);
      const dragged = rows[from];
      if (dragged === undefined || session.current !== null) return { above: 0, below: 0 };
      const heights = rows.map((row) => views.current.get(row.key)?.getFrame().height ?? 0);
      const top = sum(heights.slice(0, from));
      session.current = {
        arrangement,
        rows,
        dragged,
        heights,
        startY: top + rowY,
        distance: 0,
        hasMoved: false,
        drop: null,
      };
      setDrag({ rows, dragged, top, drop: null });
      return { above: top, below: sum(heights.slice(from + 1)) };
    },
    /** True when it would now go elsewhere. */
    onMove: (distance: number) => {
      const held = session.current;
      if (held === null) return false;
      held.distance = distance;
      held.hasMoved = held.hasMoved || Math.abs(distance) > HOLD_SLOP;
      place();
      const { arrangement, rows, heights, dragged } = held;
      const drop = held.hasMoved
        ? topicProjectDropAt({
            arrangement,
            rows,
            heights,
            dragged,
            y: held.startY + distance,
            canNest: input.canNest,
          })
        : null;
      if (isSameDrop(drop, held.drop)) return false;
      held.drop = drop;
      setDrag((current) => current && { ...current, drop });
      return drop !== null;
    },
    onEnd: (cancelled: boolean) => {
      const held = session.current;
      if (held === null) return;
      session.current = null;
      setDrag(null);
      if (cancelled) return;
      if (!held.hasMoved) input.onHold(held.dragged);
      else if (held.drop !== null) input.onDrop(held.drop.move);
    },
  };
}
