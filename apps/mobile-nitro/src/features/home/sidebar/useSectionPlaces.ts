import type { LowerHomeSection } from "@t3tools/client-runtime/home-sections";
import {
  createSectionPlaces,
  type SectionListLayout,
  sectionPlacesIn,
  SECTIONS_AT_THE_TOP,
} from "@t3tools/client-runtime/home-section-places";
import { useState } from "react";
import type { ListViewport } from "nitro-ui-renderer";

/** The list tells the height only of rows in sight. For those further down, about this much. */
const ROW_HEIGHT = 60;

/** Where every row is, from those in sight and the order of all of them. */
export function layoutInSight(
  viewport: Pick<ListViewport, "rows" | "top" | "bottom">,
  /** Of a row among all, or -1 for one the list does not have. */
  indexOf: (key: string) => number,
): SectionListLayout {
  const { rows, top } = viewport;
  const height = viewport.bottom - top;
  const first = rows[0]?.index ?? 0;
  const last = rows.at(-1)?.index ?? 0;
  const rowAt = (index: number) =>
    index < 0 ? undefined : rows.find((row) => row.index === index);
  return {
    height,
    topOf: (key) => {
      const index = indexOf(key);
      if (index < 0) return null;
      const row = rowAt(index);
      if (row !== undefined) return row.y - top;
      return index < first ? Number.NEGATIVE_INFINITY : height + (index - last - 1) * ROW_HEIGHT;
    },
    heightOf: (key) => rowAt(indexOf(key))?.height ?? null,
  };
}

/** Follows where the sections are in the sidebar while it scrolls and its rows change. */
export function useSectionPlaces(input: {
  /** The list shows sections. */
  readonly isOn: boolean;
  readonly indexOf: (key: string) => number;
  /** What stands on the list at its lower edge. */
  readonly footerHeight: number;
  /** Comes at every step of a scroll while that is so. */
  readonly onNearEnd: (section: LowerHomeSection) => void;
  /** The notification that came last. */
  readonly newestNotification: string | undefined;
  readonly onShowsNewest: (showsNewest: boolean) => void;
}) {
  const [places, setPlaces] = useState(SECTIONS_AT_THE_TOP);
  const [seen] = useState(createSectionPlaces);
  return {
    places: input.isOn ? places : SECTIONS_AT_THE_TOP,
    follow: (viewport: ListViewport) => {
      if (!input.isOn || viewport.rows.length === 0) return;
      const next = sectionPlacesIn(
        layoutInSight(viewport, input.indexOf),
        { top: 0, bottom: input.footerHeight },
        input.newestNotification,
      );
      if (next === null) return;
      seen.move(next, {
        onChange: setPlaces,
        onShowsNewest: input.onShowsNewest,
        // The list follows the row at its top by itself.
        onMoved: () => undefined,
        onNearEnd: input.onNearEnd,
      });
    },
    isBelow: (section: LowerHomeSection) => seen.read().below.includes(section),
  };
}
