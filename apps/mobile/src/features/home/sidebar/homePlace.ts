import type { LegendListRef } from "@legendapp/list/react-native";

/** All projects are one row, because one that is dragged moves among all of them. */
export const PROJECTS_ROW = "projects";

/** The row at the top of the list, right below its bar, and how far the user has gone past it. */
export function rowAtTop(list: LegendListRef | null, topInset: number) {
  const state = list?.getState();
  if (!list || !state) return null;
  for (let index = Math.max(0, state.start); index <= state.end; index += 1) {
    const row = state.data[index] as { readonly key: string } | undefined;
    const at = row && list.anchorVisibleContent({ key: row.key, hold: false });
    if (row === undefined || at === undefined) return null;
    const by = topInset + at.offset;
    // The first row is still below: what heads the list is at the top.
    if (by < 0) return null;
    if (by < (state.sizes.get(row.key) ?? 0)) return { key: row.key, by };
  }
  return null;
}

/** Brings a list that has just been laid out to a row, if it has that one. */
export function scrollToRow(list: LegendListRef | null, key: string, by: number): boolean {
  if (!list || list.getState().indexByKey(key) === undefined) return false;
  const scroll = () => list.scrollToKey({ key, animated: false, viewPosition: 0, viewOffset: -by });
  // The rows on the way there have their real height only once the list has been there.
  void scroll().then(scroll);
  return true;
}
