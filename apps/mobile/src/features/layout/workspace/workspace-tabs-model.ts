import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { Preferences } from "../../../persistence/mobile-preferences";
import {
  effectiveHiddenNavigationTabs,
  type HomePage,
  launchNavigationTab,
  resolveSelectedNavigationTab,
} from "./navigation-tab-order";
import {
  initialWorkspaceTabsState,
  workspaceTabsReducer,
  type WorkspaceScrollKey,
  type WorkspaceTab,
  type WorkspaceTabsState,
} from "./workspace-tabs-state";

type PreferencesResult = AsyncResult.AsyncResult<Preferences, unknown>;

/** Moves the selection off a tab the user has hidden or that no longer exists. */
function resolveWorkspaceTabsSelection(
  state: WorkspaceTabsState,
  preferences: PreferencesResult,
  personal: boolean,
): WorkspaceTabsState {
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const hidden = effectiveHiddenNavigationTabs(
    saved?.hiddenNavigationTabs,
    state.selectedTab,
    saved?.sharedSlotTab,
    personal,
  );
  const selected = resolveSelectedNavigationTab(
    saved?.navigationTabOrder,
    hidden,
    state.selectedTab,
  );
  return selected && selected !== state.selectedTab
    ? workspaceTabsReducer(state, { type: "select", tab: selected })
    : state;
}

// One model per provider. Handlers on frozen screens keep stale closures, so
// they read the current selection from the registry at call time.
export function createWorkspaceTabsModel(input: {
  readonly selectedTab: WorkspaceTab | undefined;
  /** The page of the chat that a link opened the app with. */
  readonly openedPageAtom: Atom.Atom<HomePage> | null;
  readonly preferencesAtom: Atom.Atom<PreferencesResult>;
  readonly personal: boolean;
}) {
  const { selectedTab, preferencesAtom } = input;
  /**
   * The page of a chat that a link opened, until the user goes to a section themselves. It follows
   * the projects, which can load after the chat is on screen.
   */
  const opened = Atom.make({ pageAtom: input.openedPageAtom });
  /** Null until something is chosen here. Saved choices can load after the launch. */
  const stored = Atom.make(
    selectedTab === undefined ? null : initialWorkspaceTabsState(selectedTab),
  );
  const launched = initialWorkspaceTabsState();
  const launchedAtom = Atom.make((get) => {
    const preferences = get(preferencesAtom);
    const tab = AsyncResult.isSuccess(preferences)
      ? launchNavigationTab(preferences.value)
      : undefined;
    return tab === undefined ? launched : { ...launched, selectedTab: tab };
  });
  const scrollOffsets: Partial<Record<WorkspaceScrollKey, number>> = {};
  return {
    stored,
    opened,
    resolved: Atom.make((get) => {
      const state = get(stored) ?? get(launchedAtom);
      const { pageAtom } = get(opened);
      return resolveWorkspaceTabsSelection(
        pageAtom === null ? state : { ...state, selectedTab: get(pageAtom) },
        get(preferencesAtom),
        input.personal,
      );
    }),
    getScrollOffset: (tab: WorkspaceScrollKey) => scrollOffsets[tab] ?? 0,
    recordScrollOffset: (tab: WorkspaceScrollKey, offset: number) => {
      scrollOffsets[tab] = offset;
    },
  };
}
