import type { NavigationState, PartialState } from "@react-navigation/native";
import {
  cancelReloadPosition,
  isReloadId,
  type ReadingPosition,
  readReloadPosition,
  type ReloadContext,
  safeReadingPosition,
  saveReload,
  setReloadPosition,
  takeReload,
} from "@t3tools/client-runtime/reload-page";
import { HOME_PAGES, type NavigationTab } from "../layout/workspace/navigation-tab-order";
import type { SettingsRouteName } from "../settings/settings-navigation";

type Page =
  | {
      name: "Thread";
      environmentId: string;
      threadId: string;
      tab: NavigationTab;
      position?: ReadingPosition;
    }
  | { name: "Home"; tab: NavigationTab }
  | { name: SettingsRouteName; tab?: never };

const settings: ReadonlySet<string> = new Set([
  "Settings",
  "SettingsAbout",
  "SettingsEnvironments",
  "SettingsAppearance",
  "SettingsLanguage",
  "SettingsKeyboard",
  "SettingsNavigation",
  "SettingsVoice",
  "SettingsNotifications",
  "SettingsThreadRows",
  "SettingsDiagnostics",
  "SettingsClientStorage",
  "SettingsLabs",
] satisfies SettingsRouteName[]);
const tabs: readonly NavigationTab[] = [...HOME_PAGES, "usage"];

// Reconstruct both on capture and on read. Never serialize route params, URLs or list data wholesale.
function pageFrom(
  name: string,
  tab: NavigationTab | undefined,
  params?: object,
  anchor?: ReadingPosition,
): Page | undefined {
  if (settings.has(name)) return { name: name as SettingsRouteName };
  if (!tab || !tabs.includes(tab)) return;
  if (name === "Home") return { name, tab };
  const { environmentId, threadId } = (params ?? {}) as Record<string, unknown>;
  if (name !== "Thread" || !isReloadId(environmentId) || !isReloadId(threadId)) return;
  const position = safeReadingPosition(anchor);
  return { name, tab, environmentId, threadId, ...(position ? { position } : {}) };
}

let selectedTab: (() => NavigationTab) | undefined;
export function registerReloadTab(read: () => NavigationTab) {
  selectedTab = read;
  return () => {
    if (selectedTab === read) selectedTab = undefined;
  };
}

function captureReloadPage(state: NavigationState | undefined) {
  const route = state?.routes[state.index];
  if (!route) return;
  const params = route.params as Record<string, unknown> | undefined;
  if (route.name === "Thread" && (params?.draft || params?.inspector)) return;
  const tab = selectedTab?.() ?? (route.name === "Thread" ? "threads" : undefined);
  const position =
    route.name === "Thread"
      ? readReloadPosition(params?.environmentId, params?.threadId)
      : undefined;
  return pageFrom(route.name, tab, params, position);
}

export function saveReloadPage(context: ReloadContext, state: () => NavigationState | undefined) {
  return saveReload(context, () => captureReloadPage(state()));
}

export function takeReloadPage(context: ReloadContext, initialURL: string | null) {
  // A live update from the former Inbox can still carry an open chat.
  return takeReload(context, initialURL, (page) =>
    pageFrom(page.name, page.tab === "inbox" ? "threads" : page.tab, page, page.position),
  );
}

export function reloadNavigationState(
  page: Page,
): Pick<PartialState<NavigationState>, "routes" | "index"> {
  cancelReloadPosition();
  const home = { name: "Home", reloadTab: page.tab };
  if ("threadId" in page) {
    const { environmentId, threadId, position } = page;
    if (position) setReloadPosition(environmentId, threadId, position);
    const thread = {
      name: "Thread",
      params: { environmentId, threadId },
    };
    return { routes: [home, thread], index: 1 };
  }
  if (page.name === "Home") return { routes: [home], index: 0 };
  const routes = [home, { name: "Settings" }];
  if (page.name !== "Settings") routes.push({ name: page.name });
  return { routes, index: routes.length - 1 };
}
