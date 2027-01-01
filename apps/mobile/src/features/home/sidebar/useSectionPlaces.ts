import type { LegendListRef } from "@legendapp/list/react-native";
import { sectionTitleKey } from "@t3tools/client-runtime/home-section-items";
import {
  createSectionPlaces,
  sectionPlacesIn,
  SECTIONS_AT_THE_TOP,
} from "@t3tools/client-runtime/home-section-places";
import type { LowerHomeSection } from "@t3tools/client-runtime/home-sections";
import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

/** Follows where the sections are in the sidebar while it scrolls and its rows change. */
export function useSectionPlaces(input: {
  readonly listRef: RefObject<LegendListRef | null>;
  /** The list is there and shows sections. */
  readonly isOn: boolean;
  /** What bars cover of the list. */
  readonly topInset: number;
  readonly bottomInset: number;
  /** Comes at every step of a scroll while that is so. */
  readonly onNearEnd: (section: LowerHomeSection) => void;
  /** The notification that came last. */
  readonly newestNotification: string | undefined;
  readonly onShowsNewest: (showsNewest: boolean) => void;
  /** The user scrolled, or what is above them changed. */
  readonly onMoved: () => void;
}) {
  const { listRef, isOn, topInset, bottomInset, onNearEnd, onShowsNewest, onMoved } = input;
  const [places, setPlaces] = useState(SECTIONS_AT_THE_TOP);
  const [seen] = useState(createSectionPlaces);

  const sync = () => {
    const list = isOn ? listRef.current : null;
    const state = list?.getState();
    if (!list || !state || !(state.scrollLength > 0)) return;
    const next = sectionPlacesIn(
      {
        height: state.scrollLength,
        topOf: (key) => {
          const place = list.anchorVisibleContent({ key, hold: false });
          return place ? -place.offset : null;
        },
        heightOf: (key) => state.sizes.get(key) ?? null,
      },
      { top: topInset, bottom: bottomInset },
      input.newestNotification,
    );
    if (next === null) return;
    seen.move(next, { onChange: setPlaces, onShowsNewest, onMoved, onNearEnd });
  };

  const syncLatest = useEffectEvent(sync);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native list's size changes, which move the sections without a scroll
  useLayoutEffect(() => {
    const state = isOn ? listRef.current?.getState() : undefined;
    if (!state) return;
    let pending = false;
    let disposed = false;
    let frame: number | undefined;
    // The list publishes its sizes inside a layout batch. Read them after it, and once more when it
    // has placed the rows by what they measure, which no event tells.
    const scheduleSync = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (disposed) return;
        syncLatest();
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(syncLatest);
      });
    };
    scheduleSync();
    const stops = [
      state.listen("totalSize", scheduleSync),
      state.listen("headerSize", scheduleSync),
    ];
    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const stop of stops) stop();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a bar that changes its height moves what is in sight
  }, [isOn, listRef, topInset, bottomInset]);

  const [visit, setVisit] = useState<{ readonly to: LowerHomeSection } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the native list once it has the rows that unfolding brought back
  useEffect(() => {
    if (visit === null) return;
    void listRef.current?.scrollToKey({
      key: sectionTitleKey(visit.to),
      animated: false,
      viewPosition: 0,
    });
  }, [visit, listRef]);

  return {
    places: isOn ? places : SECTIONS_AT_THE_TOP,
    sync,
    /** As last seen, so while the list takes in new rows still as it was before them. */
    sectionInSight: () => (isOn ? seen.read().inSight : null),
    isBelow: (section: LowerHomeSection) => seen.read().below.includes(section),
    goTo: (section: LowerHomeSection) => setVisit({ to: section }),
  };
}
