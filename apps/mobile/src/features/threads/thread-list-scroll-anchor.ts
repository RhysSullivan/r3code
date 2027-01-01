import type { LowerHomeSection } from "@t3tools/client-runtime/home-sections";
import { useRef } from "react";

import { isSectionItem, type SectionItem } from "@t3tools/client-runtime/home-section-items";
import type { ThreadListRowItem } from "./threadList";
import type { ThreadListShelfSpacerItem } from "./thread-list-shelf-anchor";

type ScrollAnchorItem =
  | ThreadListRowItem
  | ThreadListShelfSpacerItem
  | SectionItem
  | { readonly type: "list-show-more"; readonly key: string };

interface AnchorSnapshot<ItemT extends ScrollAnchorItem> {
  readonly items: ReadonlyArray<ItemT>;
  readonly enabled: boolean;
}

/** `next` only adds unpinned active rows to `prev`, above any shelf, and keeps the rest as is. */
export function isSimpleActiveInsertion<ItemT extends ScrollAnchorItem>(
  prev: ReadonlyArray<ItemT>,
  next: ReadonlyArray<ItemT>,
): boolean {
  if (prev.length === 0 || next.length <= prev.length) return false;
  let i = 0;
  let seenShelf = false;
  for (const item of next) {
    const old = prev[i];
    if (old?.key === item.key) {
      if (old.type !== item.type) return false;
      if (
        old.type === "list-thread" &&
        item.type === "list-thread" &&
        (old.item.pinned !== item.item.pinned ||
          old.item.variant !== item.item.variant ||
          old.item.snoozed !== item.item.snoozed)
      ) {
        return false;
      }
      if (
        old.type === "list-project-folder" &&
        item.type === "list-project-folder" &&
        old.collapsed !== item.collapsed
      ) {
        return false;
      }
      if (
        old.type === "list-project-folder-more" &&
        item.type === "list-project-folder-more" &&
        old.hiddenCount !== item.hiddenCount
      ) {
        return false;
      }
      if (
        old.type === "list-group" &&
        item.type === "list-group" &&
        old.heading.collapsed !== item.heading.collapsed
      ) {
        return false;
      }
      if ("expanded" in old && "expanded" in item && old.expanded !== item.expanded) return false;
      if (
        item.type !== "list-thread" &&
        item.type !== "list-group" &&
        item.type !== "list-pending" &&
        item.type !== "list-project-folder" &&
        item.type !== "list-project-folder-more"
      ) {
        seenShelf = true;
      }
      i++;
    } else if (
      seenShelf ||
      item.type !== "list-thread" ||
      (item.item.variant !== "card" && item.item.variant !== "folder") ||
      item.item.pinned ||
      item.item.snoozed
    ) {
      return false;
    }
  }
  return i === prev.length;
}

/** The rows of the threads, without what the sidebar lists around them. */
const threadsOf = <ItemT extends ScrollAnchorItem>(items: ReadonlyArray<ItemT>) =>
  items.filter((item) => !isSectionItem(item));

const groupsOf = (items: ReadonlyArray<ScrollAnchorItem>) =>
  items.filter((item) => item.type === "section-row" && item.section === "groupChats");

const isSameRows = (
  left: ReadonlyArray<ScrollAnchorItem>,
  right: ReadonlyArray<ScrollAnchorItem>,
) => left.length === right.length && left.every(({ key }, index) => key === right[index]?.key);

/**
 * Keeps a scrolled reader's rows in place when new active chats arrive above them, and in the
 * sidebar also when something changes in the sections above the one they read. Put `bindContainer`
 * on the view that wraps the list.
 */
export function useThreadListScrollAnchor<ItemT extends ScrollAnchorItem>(
  items: ReadonlyArray<ItemT>,
  enabled: boolean,
  getListState: () => { readonly isAtStart: boolean; readonly scroll: number } | undefined,
  sectionInSight: () => LowerHomeSection | null = () => null,
) {
  const committedRef = useRef<AnchorSnapshot<ItemT> | null>(null);
  const cachedRef = useRef<{ next: AnchorSnapshot<ItemT>; allowed: boolean } | null>(null);
  const next: AnchorSnapshot<ItemT> = { items, enabled };
  // Runs on the list wrapper in commitLayoutEffects after LegendList reads committedRef.
  const bindContainer = (node: unknown) => {
    if (node !== null) committedRef.current = next;
  };
  const shouldRestorePosition = (item: ItemT, _index: number, data: ReadonlyArray<ItemT>) => {
    if (item.type === "list-shelf-spacer") return false;
    const state = getListState();
    // At the top the user stays with what comes first, also while that is still loading.
    const isScrolled = state !== undefined && !state.isAtStart && state.scroll > 0;
    if (isSectionItem(item)) {
      const section = isScrolled ? sectionInSight() : null;
      if (section === null || item.type === "section-no-threads" || item.section !== section) {
        return false;
      }
      // A group chat that was written in moves to the top, which must not take the user along.
      return (
        section !== "groupChats" ||
        item.type === "section-title" ||
        isSameRows(groupsOf(committedRef.current?.items ?? []), groupsOf(items))
      );
    }
    if (cachedRef.current?.next === next) return cachedRef.current.allowed;
    const prev = committedRef.current;
    const allowed =
      data === items &&
      enabled &&
      prev !== null &&
      prev.enabled &&
      isScrolled &&
      ((items.some(isSectionItem) && isSameRows(threadsOf(prev.items), threadsOf(items))) ||
        isSimpleActiveInsertion(threadsOf(prev.items), threadsOf(items)));
    cachedRef.current = { next, allowed };
    return allowed;
  };
  return {
    bindContainer,
    maintainVisibleContentPosition: {
      data: true as const,
      size: true as const,
      shouldRestorePosition,
    },
  };
}
