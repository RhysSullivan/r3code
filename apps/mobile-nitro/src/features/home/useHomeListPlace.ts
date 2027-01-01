import { useAtomValue } from "@effect/atom-react";
import type { HomeSection } from "@t3tools/client-runtime/home-sections";
import { homeVisitsAtom, readHomePlace } from "@t3tools/client-runtime/home-place";
import { sectionTitleKey } from "@t3tools/client-runtime/home-section-items";
import { useContext, useEffect, useEffectEvent, useRef } from "react";
import type { ListViewport } from "nitro-ui-renderer";

import { useStableCallback } from "../../lib/useStableCallback.ts";
import { SidebarDrawerContext, useIsSidebarShown } from "../../navigation/splitView.ts";
import type { HomeSections, RowSection } from "./sidebar/useHomeSections.tsx";
import { useSectionPlaces } from "./sidebar/useSectionPlaces.ts";
import { rowAtTop, useHomePlace } from "./useHomePlace.ts";

/** What stands in a list of Home, beside its threads. */
export type HomeListRow =
  | { readonly type: "title"; readonly section: HomeSection }
  | { readonly type: "row"; readonly section: RowSection; readonly row: string };

export const homeTitleKey = (section: HomeSection) =>
  section === "projects" ? "title:projects" : sectionTitleKey(section);

/** Of a row of a section among those of all sections. */
export const homeRowKey = (section: RowSection, row: string) => `${section}:${row}`;

/**
 * The row at the top of the sidebar, null for its beginning, and which list showed it last. There
 * are two, that of iOS and the one a finger pulls in, and to the user they are the same.
 */
let inSidebar: {
  readonly list: object;
  readonly at: { readonly key: string; readonly by: number } | null;
} | null = null;

/** Where the user is among the threads, or in the sidebar with everything on Home. */
export function useHomeListPlace(input: {
  /** This is the page of the threads, not results or what they put away. */
  readonly isPage: boolean;
  readonly sections: HomeSections | undefined;
  readonly visible: boolean;
  /** What a row is, or undefined for a thread. */
  readonly rowOf: (key: string) => HomeListRow | undefined;
  readonly indexOf: (key: string) => number;
  readonly footerHeight: number;
  readonly onFoldThreads: () => void;
}) {
  const { sections, visible, rowOf, indexOf } = input;
  const isSidebar = sections !== undefined;
  const isInDrawer = useContext(SidebarDrawerContext) !== null;
  const isShown = useIsSidebarShown() && visible;
  const place = useHomePlace({
    page: isSidebar ? "projects" : input.isPage ? "threads" : null,
    visible: isSidebar ? isShown : visible,
    startsAtTop: isInDrawer,
    placeOf: (key) => {
      const row = rowOf(key);
      if (row === undefined) return { page: "threads", row: key };
      return row.type === "title"
        ? { page: row.section, row: null }
        : { page: row.section, row: row.row };
    },
    rowFor: ({ page, row }) => {
      if (!isSidebar) return page === "threads" ? row : null;
      if (row === null) return page === "projects" ? null : homeTitleKey(page);
      return page === "threads" ? row : homeRowKey(page, row);
    },
  });
  const loadMoreOf = (section: HomeSection) => {
    if (sections === undefined || sections.folded.includes(section)) return;
    // Older threads load by a row of their own, once that comes into sight.
    if (section === "notifications" || section === "groupChats") sections[section].loadMore();
  };
  const titles = useSectionPlaces({
    isOn: isSidebar,
    indexOf,
    footerHeight: input.footerHeight,
    onNearEnd: loadMoreOf,
    newestNotification: sections?.notifications.newestKey,
    onShowsNewest: (showsNewest) => sections?.setShowsNewest(showsNewest),
  });

  const goToSection = (section: HomeSection) => {
    const { page, row, by } = readHomePlace();
    const key = row === null || page === "threads" ? row : homeRowKey(page, row);
    if (page === section && key !== null && indexOf(key) >= 0) place.goTo(key, by);
    else place.goTo(homeTitleKey(section));
  };
  const visits = useAtomValue(homeVisitsAtom);
  const seenVisits = useRef<number | null>(null);
  const returnToPlace = useEffectEvent((visit: number) => {
    // The list comes to its place by itself when it is made.
    const isNew = seenVisits.current !== null && seenVisits.current !== visit;
    seenVisits.current = visit;
    if (isNew) goToSection(readHomePlace().page);
  });
  // A tap on a tab leads to its part of the sidebar, also when that is already on screen.
  useEffect(() => {
    if (isSidebar && visible) returnToPlace(visits);
  }, [isSidebar, visible, visits]);

  const list = useRef({});
  const goWhereUserIs = useEffectEvent(() => {
    if (inSidebar === null || inSidebar.list === list.current) return;
    const { key, by } = inSidebar.at ?? { key: homeTitleKey("projects"), by: 0 };
    if (indexOf(key) >= 0) place.goTo(key, by);
  });
  useEffect(() => {
    if (isSidebar && isShown) goWhereUserIs();
  }, [isSidebar, isShown]);
  // Folded, the user goes on in the pages, and the next sidebar starts from there.
  useEffect(() => {
    if (!isSidebar || isInDrawer) return;
    return () => {
      inSidebar = null;
    };
  }, [isSidebar, isInDrawer]);

  const follow = useStableCallback((viewport: ListViewport) => {
    place.remember(viewport);
    if (isSidebar && isShown) {
      const top = rowAtTop(viewport);
      // At its beginning it stays there, whichever row comes first once all have loaded.
      const isMoved = top !== null && (top.by > 0 || viewport.rows[0]?.index !== 0);
      inSidebar = { list: list.current, at: isMoved ? top : null };
    }
    titles.follow(viewport);
    const last = viewport.rows.at(-1);
    if (last !== undefined && last.index >= viewport.count - LOAD_AHEAD) loadMoreOf("groupChats");
  });
  return {
    below: titles.places.below,
    jump: place.jump,
    onViewportChange: follow,
    toggleSection: (section: HomeSection) => {
      if (sections === undefined) return;
      const folds =
        !sections.folded.includes(section) && (section === "projects" || !titles.isBelow(section));
      sections.fold(section, folds);
      if (section === "threads" && folds) input.onFoldThreads();
      // Out of sight, or folded away: the title leads there.
      if (!folds && section !== "projects") place.goTo(homeTitleKey(section));
    },
  };
}

/** How many rows ahead of its end the list asks for more. */
const LOAD_AHEAD = 8;
