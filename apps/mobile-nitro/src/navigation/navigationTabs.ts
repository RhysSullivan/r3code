import { HOME_SECTIONS, type HomeSection } from "@t3tools/client-runtime/home-sections";
import { msg, type Msg } from "gt-i18n";

/** The pages of Home. They share one open chat, and are one list where there is room beside it. */
export type HomePage = HomeSection;

export function isHomePage(value: unknown): value is HomePage {
  return HOME_SECTIONS.some((page) => page === value);
}

const ALL_NAVIGATION_TABS = [...HOME_SECTIONS, "pullRequests", "issues", "usage"] as const;
export type NavigationTab = (typeof ALL_NAVIGATION_TABS)[number];

/** Built, but this fork's app has no tabs for them. Links to one still open it. */
const LEFT_OUT: ReadonlyArray<NavigationTab> = ["pullRequests", "issues"];
export const NAVIGATION_TAB_ORDER: ReadonlyArray<NavigationTab> = ALL_NAVIGATION_TABS.filter(
  (tab) => !LEFT_OUT.includes(tab),
);

/** How many tabs the bar shows beside Settings. */
export const DEFAULT_NAVIGATION_TAB_CAPACITY = 4;

export const NAVIGATION_TAB_LABELS: Readonly<Record<NavigationTab, string | Msg>> = {
  projects: msg({ context: "navigation tab, topics that group threads" })`Projects`,
  notifications: msg({ context: "navigation tab, what agents have for the user" })`Notifications`,
  threads: msg({ context: "navigation tab, list of chat threads" })`Threads`,
  groupChats: msg({ context: "navigation tab, chats agents have with each other" })`Group chats`,
  pullRequests: msg({ context: "navigation tab, pull requests" })`PRs`,
  issues: msg({ context: "navigation tab, issues from an issue tracker" })`Issues`,
  usage: msg({ context: "navigation tab, provider usage limits" })`Usage`,
};

export const NAVIGATION_TAB_SETTINGS_LABELS: Readonly<Record<NavigationTab, string | Msg>> = {
  ...NAVIGATION_TAB_LABELS,
  pullRequests: msg("Pull requests"),
};

/** A tab's symbol, and the filled one while it is open where there is one. */
export const NAVIGATION_TAB_SYMBOLS = {
  projects: { icon: "folder", selected: "folder.fill" },
  notifications: { icon: "bell", selected: "bell.fill" },
  threads: { icon: "text.bubble", selected: "text.bubble.fill" },
  groupChats: {
    icon: "bubble.left.and.bubble.right",
    selected: "bubble.left.and.bubble.right.fill",
  },
  pullRequests: { icon: "arrow.triangle.branch", selected: "" },
  issues: { icon: "smallcircle.filled.circle", selected: "" },
  usage: { icon: "chart.bar.xaxis", selected: "" },
} as const satisfies Readonly<
  Record<NavigationTab, { readonly icon: string; readonly selected: string }>
>;

export function isNavigationTab(value: unknown): value is NavigationTab {
  return NAVIGATION_TAB_ORDER.some((tab) => tab === value);
}

/** Complete older preferences without losing their order or retaining removed sections. */
export function resolveNavigationTabOrder(saved?: readonly unknown[]): readonly NavigationTab[] {
  if (!saved?.length) return NAVIGATION_TAB_ORDER;
  const order = saved.filter(isNavigationTab);
  // Preferences from before Home had pages would put them behind what the bar has room for.
  const pages = HOME_SECTIONS.every((page) => order.includes(page)) ? [] : HOME_SECTIONS;
  return [...new Set([...pages, ...order, ...NAVIGATION_TAB_ORDER])];
}

export function moveNavigationTab(
  saved: readonly unknown[] | undefined,
  tab: NavigationTab,
  position: number,
): readonly NavigationTab[] {
  const order = [...resolveNavigationTabOrder(saved)];
  const from = order.indexOf(tab);
  if (from === -1) return order;
  const to = Math.max(0, Math.min(order.length - 1, position));
  order.splice(from, 1);
  order.splice(to, 0, tab);
  return order;
}

export function resolveHiddenNavigationTabs(saved?: readonly unknown[]): readonly NavigationTab[] {
  return [...new Set(saved?.filter(isNavigationTab) ?? [])];
}

export function toggleNavigationTabVisibility(
  saved: readonly unknown[] | undefined,
  tab: NavigationTab,
): readonly NavigationTab[] {
  const hidden = resolveHiddenNavigationTabs(saved);
  return hidden.includes(tab) ? hidden.filter((candidate) => candidate !== tab) : [...hidden, tab];
}

export function enabledNavigationTabs(
  saved?: readonly unknown[],
  hidden?: readonly unknown[],
): readonly NavigationTab[] {
  const excluded = resolveHiddenNavigationTabs(hidden);
  return resolveNavigationTabOrder(saved).filter((tab) => !excluded.includes(tab));
}

export function visibleNavigationTabs(
  saved?: readonly unknown[],
  hidden?: readonly unknown[],
  capacity = DEFAULT_NAVIGATION_TAB_CAPACITY,
): readonly NavigationTab[] {
  return enabledNavigationTabs(saved, hidden).slice(0, capacity);
}

export function overflowNavigationTabs(
  saved?: readonly unknown[],
  hidden?: readonly unknown[],
  capacity = DEFAULT_NAVIGATION_TAB_CAPACITY,
): readonly NavigationTab[] {
  return enabledNavigationTabs(saved, hidden).slice(capacity);
}

/** The tab the app opens on: the one it was left on, or the first. Null where only Settings is. */
export function launchNavigationTab(
  visible: readonly NavigationTab[],
  saved: unknown,
): NavigationTab | null {
  return visible.find((tab) => tab === saved) ?? visible[0] ?? null;
}
