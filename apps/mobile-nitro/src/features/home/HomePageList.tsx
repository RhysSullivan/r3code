import type { HomeSection } from "@t3tools/client-runtime/home-sections";
import { isMostlyInSight } from "@t3tools/client-runtime/home-section-places";
import type { HomePageRow } from "@t3tools/client-runtime/home-section-items";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  List,
  ListDataSource,
  type ListItem,
  type ListRenderers,
  type ListViewport,
  View,
} from "nitro-ui-renderer";

import { useStableCallback } from "../../lib/useStableCallback.ts";
import { isListScrolling, waitForScrollIdle } from "../../ui/uikit.ts";
import { useHomePlace } from "./useHomePlace.ts";

/** What bars and notices cover of a list, beyond what UIKit keeps clear by itself. */
export interface HomePageInsets {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** What every page of Home gets from where it is shown. */
export interface HomePageProps {
  readonly pane: "screen" | "sidebar";
  /** On screen, not under a chat, another page or search results. */
  readonly isVisible: boolean;
  readonly insets: HomePageInsets;
  readonly fullSwipeWidth: number | undefined;
}

/** How a list lets its rows be swiped. The native row closes the one that was open. */
export interface RowSwipe {
  readonly fullSwipeWidth: number | undefined;
}

export type { HomePageRow };

type Rows = Record<string, null>;
type RowKind = "header" | "row" | "empty";

/** The type and the kind in one, because the list tells a renderer nothing but the item. */
const HEADER = "header";
const EMPTY = "empty";
const ROW = "row:";

const RowContext = createContext<(kind: RowKind, key: string) => ReactNode>(() => null);

function Row(props: { readonly kind: RowKind; readonly rowKey: string }) {
  return use(RowContext)(props.kind, props.rowKey);
}

const kindOf = (type: string): RowKind => (type === HEADER || type === EMPTY ? type : "row");
const renderRowItem = (props: { readonly item: ListItem<Rows> }) => (
  <Row kind={kindOf(props.item.type)} rowKey={props.item.key} />
);

/**
 * Answers for every type. The list still holds the rows from before while newer ones are on their
 * way to it, so a type that is gone from `rows` must keep its renderer.
 */
const rowRenderers = new Proxy<ListRenderers<Rows>>({}, { get: () => renderRowItem });

/** How many rows ahead of its end the list asks for more. */
const LOAD_AHEAD = 8;

/**
 * The list a page of Home fills the screen with. It stays in place while another page shows, so it
 * comes back where it was left, and it loads more as the user scrolls.
 */
export function HomePageList(
  props: HomePageProps & {
    /** Null for a list that takes the place of the page. */
    readonly page: Exclude<HomeSection, "threads"> | null;
    readonly rows: ReadonlyArray<HomePageRow>;
    readonly renderRow: (key: string, swipe: RowSwipe) => ReactNode;
    readonly header: ReactElement;
    readonly empty: ReactElement | null;
    readonly estimatedRowSize: number;
    readonly onEndReached?: () => void;
    /** Tells whether the user has most of this row in front of them. */
    readonly watchedRow?: string | undefined;
    readonly onWatchedRowShown?: (isShown: boolean) => void;
  },
) {
  const { insets, isVisible, page, rows, renderRow, header, empty, watchedRow } = props;
  const swipe: RowSwipe = { fullSwipeWidth: props.fullSwipeWidth };
  const [source] = useState(
    () => new ListDataSource<Rows>({ isContentEqualByType: sameContentOfEveryType() }),
  );
  const items = useMemo(
    (): ReadonlyArray<ListItem<Rows>> => [
      { type: HEADER, key: HEADER, data: null },
      ...(rows.length > 0
        ? rows.map(({ key, type }) => ({ type: `${ROW}${type}`, key, data: null }))
        : [{ type: EMPTY, key: EMPTY, data: null }]),
    ],
    [rows],
  );
  // A layout effect hands over rows that are known at mount in the commit that mounts the list.
  // Rows that change under a moving finger wait until it stops.
  useLayoutEffect(() => {
    if (!isVisible && source.itemCount > 0) return;
    if (source.itemCount === 0 || !isListScrolling()) {
      source.replaceData(items);
      return;
    }
    let cancelled = false;
    void waitForScrollIdle().then(() => {
      if (!cancelled) source.replaceData(items);
    });
    return () => {
      cancelled = true;
    };
  }, [source, items, isVisible]);
  const place = useHomePlace({
    page,
    visible: isVisible,
    placeOf: (key) =>
      page === null ? null : { page, row: key === HEADER || key === EMPTY ? null : key },
    rowFor: (last) => (last.page === page ? last.row : null),
  });
  const draw = (kind: RowKind, key: string) => {
    if (kind === "header") return header;
    if (kind === "row") return renderRow(key, swipe);
    return empty === null ? null : <View layout={{ paddingTop: 56 }}>{empty}</View>;
  };
  const wasShown = useRef<boolean | null>(null);
  const lastViewport = useRef<ListViewport | null>(null);
  const watchRow = useStableCallback((viewport: ListViewport, watched = watchedRow) => {
    const row = viewport.rows.find(({ key }) => key === watched);
    const isShown =
      row !== undefined &&
      isMostlyInSight(
        { at: row.y, height: row.height },
        viewport.top,
        viewport.bottom - insets.bottom,
      );
    if (isShown === wasShown.current) return;
    wasShown.current = isShown;
    props.onWatchedRowShown?.(isShown);
  });
  // The native list says where its rows are only when they move, not when another one is watched.
  useEffect(() => {
    if (lastViewport.current !== null) watchRow(lastViewport.current, watchedRow);
  }, [watchRow, watchedRow]);
  const follow = useStableCallback((viewport: ListViewport) => {
    place.remember(viewport);
    lastViewport.current = viewport;
    watchRow(viewport);
    const last = viewport.rows.at(-1);
    if (last !== undefined && last.index >= viewport.count - LOAD_AHEAD) props.onEndReached?.();
  });
  return (
    <RowContext value={draw}>
      <List
        dataSource={source}
        renderers={rowRenderers}
        estimatedItemSize={props.estimatedRowSize}
        contentPadding={{ top: 4, bottom: insets.bottom, left: insets.left, right: insets.right }}
        showsVerticalScrollIndicator={false}
        {...(place.jump === null ? {} : { jumpTo: place.jump })}
        onViewportChange={follow}
        layout={{ flex: 1 }}
      />
    </RowContext>
  );
}

/** What a row shows comes through the context, so its item is the same as long as its key is. */
function sameContentOfEveryType() {
  const same = () => true;
  return new Proxy<Record<string, () => boolean>>({}, { get: () => same });
}
