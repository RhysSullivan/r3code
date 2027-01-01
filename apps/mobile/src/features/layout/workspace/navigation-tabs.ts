import { personalClient } from "../../../lib/personalClient";
import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-react-native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Platform } from "react-native";
import {
  NAVIGATION_TAB_LABELS,
  effectiveHiddenNavigationTabs,
  enabledNavigationTabs,
  resolveNavigationTabOrder,
  isSharedSlotTab,
  type NavigationTab,
} from "./navigation-tab-order";
import type { AppSymbolName } from "../../../components/ui/AppSymbol";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { PullRequestGlyph } from "../../pull-requests/pullRequestGlyphs";
import { useWorkspaceTabsSelector } from "./WorkspaceTabsContext";

export const WORKSPACE_TAB_LABELS = {
  ...NAVIGATION_TAB_LABELS,
  ...(Platform.OS === "ios"
    ? {
        pullRequests: msg({ context: "navigation tab, pull requests" })`PRs`,
      }
    : {}),
};

export const NAVIGATION_TAB_ICONS = {
  projects: "folder",
  notifications: "bell",
  groupChats: "bubble.left.and.bubble.right",
  threads: "text.bubble",
  pullRequests: PullRequestGlyph.pullRequest,
  issues: "git.issue",
  workflows: "point.3.connected.trianglepath.dotted",
  usage: "chart.bar.xaxis",
} as const satisfies Readonly<Record<NavigationTab, AppSymbolName>>;

/** Filled while the section is open, for those whose symbol has such a form. */
export const SELECTED_NAVIGATION_TAB_ICONS: Partial<
  Record<NavigationTab, Extract<AppSymbolName, string>>
> = {
  projects: "folder.fill",
  notifications: "bell.fill",
  groupChats: "bubble.left.and.bubble.right.fill",
  threads: "text.bubble.fill",
};

export function useNavigationTabOrder() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences)
    ? preferences.value.navigationTabOrder
    : undefined;
  const order = resolveNavigationTabOrder(saved);
  return personalClient ? order.filter((tab) => !isSharedSlotTab(tab)) : order;
}

export function useHiddenNavigationTabs() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const selected = useWorkspaceTabsSelector((state) => state.selectedTab) ?? "threads";
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  return effectiveHiddenNavigationTabs(
    saved?.hiddenNavigationTabs,
    selected,
    saved?.sharedSlotTab,
    personalClient,
  );
}

export function useEnabledNavigationTabs() {
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  return enabledNavigationTabs(order, hidden);
}
