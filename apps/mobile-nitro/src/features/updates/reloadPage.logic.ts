import {
  isReloadId,
  type ReadingPosition,
  safeReadingPosition,
} from "@t3tools/client-runtime/reload-page";

import type { SettingsRoutes, TabRoutes } from "../../routes.ts";

/** What is open in the tab that is on screen. */
export interface OpenScreen {
  readonly tab: string;
  readonly name: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** Screens on the tab's stack, its root included. */
  readonly depth: number;
}

export type ReloadPage =
  | { readonly name: "Tab"; readonly tab: keyof TabRoutes }
  | {
      readonly name: "Thread";
      readonly environmentId: string;
      readonly threadId: string;
      readonly position?: ReadingPosition;
    }
  | { readonly name: "Settings"; readonly screen: ReloadSettingsScreen };

const tabs: Readonly<Record<keyof TabRoutes, true>> = {
  Chats: true,
  PullRequests: true,
  IssuesTab: true,
  UsageTab: true,
  SettingsTab: true,
};

// Settings pages that hold nothing half-typed and need no more than their name to open.
const settings = {
  About: true,
  Appearance: true,
  Chat: true,
  ClientStorage: true,
  Diagnostics: true,
  Diffs: true,
  Environments: true,
  General: true,
  Keyboard: true,
  Language: true,
  NavigationTabs: true,
  Notifications: true,
  ThreadRows: true,
  Voice: true,
} satisfies Partial<Record<keyof SettingsRoutes, true>>;
export type ReloadSettingsScreen = keyof typeof settings;

/** The open page, if it can be opened again from known fields alone. */
export function captureReloadPage(
  open: OpenScreen,
  position: (environmentId: unknown, threadId: unknown) => ReadingPosition | undefined,
): ReloadPage | undefined {
  if (open.depth <= 1) return parseReloadPage({ name: "Tab", tab: open.tab });
  if (open.name !== "Thread") return parseReloadPage({ name: "Settings", screen: open.name });
  const { environmentId, threadId } = open.params;
  return parseReloadPage({
    name: "Thread",
    environmentId,
    threadId,
    position: position(environmentId, threadId),
  });
}

/** Rebuilds a page out of the fields known here, so nothing else is ever written or trusted. */
export function parseReloadPage(page: {
  readonly name?: unknown;
  readonly tab?: unknown;
  readonly screen?: unknown;
  readonly environmentId?: unknown;
  readonly threadId?: unknown;
  readonly position?: ReadingPosition | undefined;
}): ReloadPage | undefined {
  const { name, tab, screen, environmentId, threadId } = page;
  if (name === "Tab" && typeof tab === "string" && Object.hasOwn(tabs, tab)) {
    return { name, tab: tab as keyof TabRoutes };
  }
  if (name === "Settings" && typeof screen === "string" && Object.hasOwn(settings, screen)) {
    return { name, screen: screen as ReloadSettingsScreen };
  }
  if (name !== "Thread" || !isReloadId(environmentId) || !isReloadId(threadId)) return;
  const position = safeReadingPosition(page.position);
  return { name, environmentId, threadId, ...(position ? { position } : {}) };
}
