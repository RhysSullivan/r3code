import type { LegendListRef } from "@legendapp/list/react-native";
import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";

/** So little that the user has not scrolled away from the top. */
const AT_TOP = 40;

/**
 * Keeps a list that is at its top there when the bar above it gets its real height, which on iOS
 * comes after the list. UIKit leaves the list where it is, with its first row under the bar.
 */
export function useStaysAtTop(
  listRef: RefObject<LegendListRef | null>,
  topInset: number,
  scrolledBy: () => number,
) {
  const inset = useRef(topInset);
  const isAtTop = useEffectEvent(() => scrolledBy() < AT_TOP);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the native list after the commit that gave it another inset
  useLayoutEffect(() => {
    if (Platform.OS !== "ios" || inset.current === topInset) return;
    inset.current = topInset;
    if (isAtTop()) void listRef.current?.scrollToOffset({ offset: -topInset, animated: false });
  }, [listRef, topInset]);
}
