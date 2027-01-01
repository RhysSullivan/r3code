import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isAgentGroupThread } from "@t3tools/contracts/agentGroups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";

import {
  type HomePage,
  isHomePage,
  visibleNavigationTabs,
} from "../../navigation/navigationTabs.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { projectCoordinatorKeysAtom } from "../../state/topicProjects.ts";

/** The pages of Home that have a tab, as text, so that other settings change nothing here. */
const homeTabsAtom = Atom.map(preferencesAtom, (preferences) =>
  visibleNavigationTabs(preferences.navigationTabOrder, preferences.hiddenNavigationTabs)
    .filter(isHomePage)
    .join(","),
).pipe(Atom.keepAlive);

/** The page of Home that lists a chat, which Back leads to from a link. */
const homePageOfThreadAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = JSON.parse(key) as ScopedThreadRef;
  return Atom.make((get): HomePage =>
    isAgentGroupThread(threadId)
      ? "groupChats"
      : get(projectCoordinatorKeysAtom).has(scopedThreadKey({ environmentId, threadId }))
        ? "projects"
        : "threads",
  );
});

/**
 * What the user chose: a page, or the chat of a link, whose page follows the projects, which can
 * load after the chat is on screen. Null until then, for the page the app was left on.
 */
const chosenAtom = Atom.make<HomePage | { readonly chat: string } | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:chosen-home-page"),
);

/** The page of Home that is open. The others wait under it, so it is no route of the navigator. */
export const openHomePageAtom = Atom.make((get): HomePage => {
  // Only iOS has a tab for each of them.
  if (Platform.OS === "android") return "threads";
  const chosen = get(chosenAtom);
  const page =
    chosen === null
      ? get(preferencesAtom).navigationTab
      : typeof chosen === "string"
        ? chosen
        : get(homePageOfThreadAtom(chosen.chat));
  const tabs = get(homeTabsAtom).split(",") as ReadonlyArray<HomePage | "">;
  return tabs.find((tab) => tab !== "" && tab === page) || tabs[0] || "projects";
}).pipe(Atom.keepAlive, Atom.withLabel("nitro:open-home-page"));

/** Opens a page of Home, on which the app opens the next time too. */
export function openHomePage(page: HomePage): void {
  appAtomRegistry.set(chosenAtom, page);
  rememberNavigationTab(page);
}

/** Puts the page that lists a chat under it, for a chat that opens from somewhere else. */
export function openHomePageOf({ environmentId, threadId }: ScopedThreadRef): void {
  appAtomRegistry.set(chosenAtom, { chat: JSON.stringify({ environmentId, threadId }) });
}

/** The app opens on this tab the next time. */
export function rememberNavigationTab(tab: HomePage | "usage"): void {
  if (readPreferences().navigationTab !== tab) void savePreferences({ navigationTab: tab });
}
