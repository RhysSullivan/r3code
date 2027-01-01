import { type ComponentRef, type RefObject, useRef } from "react";
import { Dimensions, View } from "react-native";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";

/**
 * Loads the next page of a plain scroll view as the reader nears its `NearbyEnd`, in place of
 * a "Load more" button. `page` names that page: it is asked for once by itself, and again only by
 * the reader's own drag, so a failure is not repeated and nothing loads unread.
 */
export function useLoadNearby(page: string | null, load: () => void) {
  const marker = useRef<ComponentRef<typeof View>>(null);
  const asked = useRef<string | null>(null);
  const check = (dragged: boolean) => {
    if (page === null || (asked.current === page && !dragged)) return;
    marker.current?.measureInWindow((_x, y, _width, height) => {
      if (y + height < 0 || y > Dimensions.get("window").height * 1.5) return;
      asked.current = page;
      load();
    });
  };
  return {
    end: { ref: marker, onLayout: () => check(false) },
    scroll: {
      onScrollBeginDrag: () => check(true),
      onScrollEndDrag: () => check(false),
      onMomentumScrollEnd: () => check(false),
    },
  };
}

/** Where the next page goes: takes `end` from `useLoadNearby`. */
export function NearbyEnd({
  ref,
  onLayout,
  loading,
  loadingLabel,
}: {
  readonly ref: RefObject<ComponentRef<typeof View> | null>;
  readonly onLayout: () => void;
  readonly loading: boolean;
  /** What a screen reader says of the spinner. */
  readonly loadingLabel?: string;
}) {
  return (
    <View ref={ref} onLayout={onLayout} collapsable={false} className="h-11 justify-center">
      {loading ? (
        <AppActivityIndicator colorClassName="accent-icon" accessibilityLabel={loadingLabel} />
      ) : null}
    </View>
  );
}
