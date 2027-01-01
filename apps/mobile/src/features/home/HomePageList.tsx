import { type LegendListRef } from "@legendapp/list/react-native";
import { readHomePlace, rememberHomePlace } from "@t3tools/client-runtime/home-place";
import { isMostlyInSight } from "@t3tools/client-runtime/home-section-places";
import type { HomePageRow } from "@t3tools/client-runtime/home-section-items";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { Platform, View } from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import type { RowSwipe } from "../activity/ActivityRow";
import { THREAD_LIST_ROW_LAYOUT } from "../threads/threadListAnimations";
import type { HomePage } from "../layout/workspace/navigation-tab-order";
import { useFabScroll } from "./FabScrollContext";
import { holdLaunchSplashForHomeRows, settleLaunchSplashHomeRows } from "./home-launch-splash";
import { renderHomeScrollView } from "./homeScrollView";
import { rowAtTop, scrollToRow } from "./sidebar/homePlace";
import { useStaysAtTop } from "./useStaysAtTop";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "./thread-swipe-actions";

/** What bars and notices cover of a list. */
export interface HomePageInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  /** UIKit adds the top by itself. */
  readonly isTopAutomatic?: boolean;
}

/** What every page of Home gets from where it is shown. */
export interface HomePageProps {
  readonly pane: "screen" | "sidebar";
  /** On screen, not under a chat, another page or search results. */
  readonly isVisible: boolean;
  readonly insets: HomePageInsets;
  readonly fullSwipeWidth: number | undefined;
}

const RowContext = createContext<(key: string) => ReactNode>(() => null);

function Row(props: { readonly rowKey: string }) {
  return use(RowContext)(props.rowKey);
}

const renderListRow = ({ item }: { readonly item: HomePageRow }) => <Row rowKey={item.key} />;
const keyOf = (item: HomePageRow) => item.key;
const typeOf = (item: HomePageRow) => item.type;

/**
 * The list a page of Home fills the screen with. It stays in place while another page shows, so it
 * comes back where it was left, and it loads more as the user scrolls.
 */
export function HomePageList(
  props: HomePageProps & {
    readonly testID: string;
    /** Null for a list that takes the place of the page. */
    readonly page: Exclude<HomePage, "threads"> | null;
    readonly rows: ReadonlyArray<HomePageRow>;
    readonly renderRow: (key: string, swipe: RowSwipe) => ReactNode;
    readonly header: ReactElement;
    readonly empty: ReactElement | null;
    readonly estimatedRowSize: number;
    readonly listRef?: RefObject<LegendListRef | null>;
    readonly onEndReached?: () => void;
    /** Tells whether the user has most of this row in front of them. */
    readonly watchedRow?: string | undefined;
    readonly onWatchedRowShown?: (isShown: boolean) => void;
  },
) {
  const { insets, isVisible, page, rows, watchedRow, onWatchedRowShown, pane } = props;
  const ownRef = useRef<LegendListRef>(null);
  const listRef = props.listRef ?? ownRef;
  const openRow = useRef<SwipeableMethods | null>(null);
  const offset = useRef(0);
  const wasShown = useRef<boolean | null>(null);
  const gesture = useNativeGesture();
  const onFabScroll = useFabScroll();
  // Until then the list is at its top because it has just been made, not because the user is there.
  const hasReturned = useRef(false);
  const rememberPlace = () => {
    if (page === null || !hasReturned.current) return;
    const row = rowAtTop(listRef.current, insets.top);
    rememberHomePlace({ page, row: row?.key ?? null, by: row?.by ?? 0 });
  };
  const rememberPlaceLatest = useEffectEvent(rememberPlace);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page that comes back to the screen is where the user is now, also before they scroll it
  useEffect(() => {
    if (isVisible && listRef.current?.getState().isAtStart === false) rememberPlaceLatest();
  }, [isVisible, listRef]);
  const returnToPlace = () => {
    if (hasReturned.current) return;
    hasReturned.current = true;
    const place = readHomePlace();
    if (place.page === page && place.row !== null) {
      scrollToRow(listRef.current, place.row, place.by);
    }
  };
  const watchRow = (watched = watchedRow) => {
    const list = listRef.current;
    const state = list?.getState();
    if (!list || !state || onWatchedRowShown === undefined) return;
    const place =
      watched === undefined ? undefined : list.anchorVisibleContent({ key: watched, hold: false });
    const isShown =
      watched !== undefined &&
      place !== undefined &&
      isMostlyInSight(
        { at: -place.offset, height: state.sizes.get(watched) ?? 0 },
        insets.top,
        state.scrollLength - insets.bottom,
      );
    if (isShown === wasShown.current) return;
    wasShown.current = isShown;
    onWatchedRowShown(isShown);
  };
  const watchRowLatest = useEffectEvent(watchRow);
  const isWatching = onWatchedRowShown !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native list's size changes, which move the watched row without a scroll
  useEffect(() => {
    const state = isWatching ? listRef.current?.getState() : undefined;
    if (!state) return;
    const look = () => watchRowLatest(watchedRow);
    let frame = requestAnimationFrame(look);
    const stop = state.listen("totalSize", () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    });
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [isWatching, listRef, watchedRow]);
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: (event) => {
      onFabScroll?.(event);
      offset.current = event.nativeEvent.contentOffset.y + insets.top;
      rememberPlace();
      watchRow();
    },
    onScrollBeginDrag: () => openRow.current?.close(),
  });
  const swipe: RowSwipe = {
    fullSwipeWidth: props.fullSwipeWidth,
    simultaneousGesture: gesture,
    onWillOpen: (methods) => {
      if (openRow.current === methods) return;
      openRow.current?.close();
      openRow.current = methods;
    },
    onClose: (methods) => {
      if (openRow.current === methods) openRow.current = null;
    },
  };
  useStaysAtTop(listRef, insets.isTopAutomatic ? 0 : insets.top, () => offset.current);
  const holdsSplash = isVisible && rows.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the native launch splash, which is outside React, until the first rows are laid out
  useLayoutEffect(() => (holdsSplash ? holdLaunchSplashForHomeRows() : undefined), [holdsSplash]);
  const isIos = Platform.OS === "ios";
  return (
    <RowContext value={(key) => props.renderRow(key, swipe)}>
      <SwipeableScrollGateProvider enabled={swipeEnabled}>
        <GestureDetector gesture={gesture}>
          <AnimatedLegendList
            ref={listRef}
            testID={props.testID}
            itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
            renderScrollComponent={
              !isIos ? undefined : pane === "sidebar" ? NativeScrollView : renderHomeScrollView
            }
            data={rows}
            renderItem={renderListRow}
            keyExtractor={keyOf}
            getItemType={typeOf}
            estimatedItemSize={props.estimatedRowSize}
            drawDistance={500}
            recycleItems
            maintainVisibleContentPosition={{
              data: true,
              size: true,
              // At the top the user stays with what comes first. Further down they keep what they
              // read, but never go along with a row that moves to the top.
              shouldRestorePosition: (item, _index, data) =>
                offset.current > 0 && item.key !== data[0]?.key,
            }}
            onLoad={() => {
              settleLaunchSplashHomeRows();
              returnToPlace();
            }}
            onEndReached={props.onEndReached}
            onEndReachedThreshold={1}
            ListHeaderComponent={props.header}
            // Lifted above the rows, so that nothing opened or dragged in it is covered.
            ListHeaderComponentStyle={{ zIndex: 1 }}
            ListEmptyComponent={
              props.empty === null ? null : <View className="pt-16">{props.empty}</View>
            }
            automaticallyAdjustsScrollIndicatorInsets={isIos}
            contentInsetAdjustmentBehavior={insets.isTopAutomatic ? "automatic" : "never"}
            contentInset={isIos && !insets.isTopAutomatic ? { top: insets.top } : undefined}
            contentContainerStyle={{
              paddingTop: 4,
              paddingBottom: insets.bottom,
              paddingLeft: insets.left,
              paddingRight: insets.right,
            }}
            // A tap on the status bar works only while one list on screen answers to it.
            scrollsToTop={isVisible}
            showsVerticalScrollIndicator={false}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            {...scrollGateHandlers}
            scrollEventThrottle={16}
            style={{ flex: 1 }}
          />
        </GestureDetector>
      </SwipeableScrollGateProvider>
    </RowContext>
  );
}
