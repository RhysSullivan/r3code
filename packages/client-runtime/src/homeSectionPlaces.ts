import { LOWER_HOME_SECTIONS, type LowerHomeSection } from "./homeSections.ts";
import { sectionRowKey, sectionTitleKey } from "./homeSectionItems.ts";

/** Of the titles below the projects, which the list and the copies at the lower edge share. */
export const SECTION_TITLE_HEIGHT = 40;

/** How far ahead of the end of a section more of it loads. */
const LOAD_AHEAD = 400;

/** Below this share of the list the copies would leave too little of it. */
const MAX_COPIES_SHARE = 1 / 4;

/** Where the user is in the sidebar, as seen from the sections below the projects. */
export interface SectionPlaces {
  /** Those further down than the list shows, of which a copy of the title stays at the lower edge. */
  readonly below: ReadonlyArray<LowerHomeSection>;
  /** The one the user is in: the last whose title is up at the top, or further. */
  readonly inSight: LowerHomeSection | null;
  /**
   * Those whose end is close, unless more of them would push away what the user is in. The last
   * one ends the list, which loads more of it by itself.
   */
  readonly nearEndOf: ReadonlyArray<LowerHomeSection>;
  /** Most of the newest notification is in sight. */
  readonly showsNewest: boolean;
}

/** Whether most of a row is in sight, and not behind a bar. */
export const isMostlyInSight = (
  row: { readonly at: number; readonly height: number },
  top: number,
  bottom: number,
): boolean =>
  row.height > 0 &&
  Math.min(bottom, row.at + row.height) - Math.max(top, row.at) >= row.height * 0.6;

/** Every distance is from the top of the list. `top` and `bottom` leave out what bars cover. */
export function sectionPlaces(input: {
  readonly top: number;
  readonly bottom: number;
  /** Null for a section the list does not have. */
  readonly titles: Readonly<Record<LowerHomeSection, number | null>>;
  readonly newest: { readonly at: number; readonly height: number } | null;
}): SectionPlaces {
  const { top, bottom, titles, newest } = input;
  const listed = LOWER_HOME_SECTIONS.flatMap((section) => {
    const at = titles[section];
    return at === null ? [] : [{ section, at }];
  });
  const isReached = (at: number) => at < top + (bottom - top) / 3;
  const edgeAbove = (copies: number) => bottom - copies * SECTION_TITLE_HEIGHT;
  const outOfSight: LowerHomeSection[] = [];
  // The last one takes the edge, and each other stays right above the next.
  for (const { section, at } of [...listed].reverse()) {
    if (at + SECTION_TITLE_HEIGHT > edgeAbove(outOfSight.length)) outOfSight.unshift(section);
  }
  const hasRoom = bottom - edgeAbove(outOfSight.length) <= (bottom - top) * MAX_COPIES_SHARE;
  const below = hasRoom ? outOfSight : outOfSight.filter((section) => section === "threads");
  const edge = edgeAbove(below.length);
  return {
    below,
    inSight: listed.findLast(({ at }) => isReached(at))?.section ?? null,
    nearEndOf: listed.flatMap(({ section }, index) => {
      const end = listed[index + 1]?.at;
      return end !== undefined && !isReached(end) && end < bottom + LOAD_AHEAD ? [section] : [];
    }),
    showsNewest: newest !== null && isMostlyInSight(newest, top, edge),
  };
}

export const SECTIONS_AT_THE_TOP: SectionPlaces = {
  below: [],
  inSight: null,
  nearEndOf: [],
  showsNewest: false,
};

const isSame = (left: SectionPlaces, right: SectionPlaces) =>
  left.below.join() === right.below.join() &&
  left.inSight === right.inSight &&
  left.showsNewest === right.showsNewest;

/** What a list that is laid out says of itself. */
export interface SectionListLayout {
  readonly height: number;
  /** How far down from the top of the list an item is, or null for one it does not have. */
  readonly topOf: (key: string) => number | null;
  readonly heightOf: (key: string) => number | null;
}

/** Null until the list is laid out: the title of Threads is always there after that. */
export function sectionPlacesIn(
  list: SectionListLayout,
  /** What bars cover of the list. */
  insets: { readonly top: number; readonly bottom: number },
  /** The notification that came last. What waits for the user can stand above it. */
  newestNotification?: string | undefined,
): SectionPlaces | null {
  const titleAt = (section: LowerHomeSection) => list.topOf(sectionTitleKey(section));
  const titles = {
    notifications: titleAt("notifications"),
    threads: titleAt("threads"),
    groupChats: titleAt("groupChats"),
  };
  if (titles.threads === null) return null;
  // Folded away, the list does not have it.
  const newest =
    newestNotification === undefined ? null : sectionRowKey("notifications", newestNotification);
  const at = newest === null ? null : list.topOf(newest);
  return sectionPlaces({
    top: insets.top,
    bottom: list.height - insets.bottom,
    titles,
    newest: newest === null || at === null ? null : { at, height: list.heightOf(newest) ?? 0 },
  });
}

/** Remembers where the sections were last seen, and tells what a scroll or new rows changed. */
export function createSectionPlaces() {
  let last = SECTIONS_AT_THE_TOP;
  return {
    /** As last seen, so while the list takes in new rows still as it was before them. */
    read: () => last,
    move: (
      next: SectionPlaces,
      tell: {
        /** For what is drawn from them. */
        readonly onChange: (places: SectionPlaces) => void;
        readonly onShowsNewest: (showsNewest: boolean) => void;
        /** The user scrolled, or what is above them changed. */
        readonly onMoved: () => void;
        /** Comes at every step of a scroll while that is so. */
        readonly onNearEnd: (section: LowerHomeSection) => void;
      },
    ) => {
      const previous = last;
      last = next;
      if (!isSame(previous, next)) tell.onChange(next);
      if (previous.showsNewest !== next.showsNewest) tell.onShowsNewest(next.showsNewest);
      tell.onMoved();
      for (const section of next.nearEndOf) tell.onNearEnd(section);
    },
  };
}
