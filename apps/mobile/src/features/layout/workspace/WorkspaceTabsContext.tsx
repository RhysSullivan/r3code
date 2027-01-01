import { personalClient } from "../../../lib/personalClient";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import {
  createContext,
  use,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";

import { registerReloadTab } from "../../updates/reload-page";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import { type HomePage, isSharedSlotTab } from "./navigation-tab-order";
import { homePageOfThread, registerWorkspaceTabs } from "./homePage";
import { createWorkspaceTabsModel } from "./workspace-tabs-model";
import {
  workspaceTabsReducer,
  type WorkspaceScrollKey,
  type WorkspaceSearchTab,
  type WorkspaceTab,
  type WorkspaceTabsAction,
  type WorkspaceTabsState,
} from "./workspace-tabs-state";
import { useSourceRegistry } from "../../../native/useSourceRegistry";

// The context carries no tab state, so its value survives tab switches. Every mounted tab reads it,
// and a value that changed per switch re-rendered all of them, hidden ones included.
export const WorkspaceTabsContext = createContext<{
  readonly stateAtom: Atom.Atom<WorkspaceTabsState>;
  readonly dispatch: Dispatch<WorkspaceTabsAction>;
  readonly isTabActive: (tab: WorkspaceTab) => boolean;
  readonly bottomClearance: number;
  readonly settingsOpen: boolean;
  readonly getScrollOffset: (tab: WorkspaceScrollKey) => number;
  readonly recordScrollOffset: (tab: WorkspaceScrollKey, offset: number) => void;
  /** Leaves search and returns the list to where it was when search began. */
  readonly cancelSearch: (tab: WorkspaceSearchTab) => void;
} | null>(null);

const noWorkspaceTabsAtom = Atom.make<WorkspaceTabsState | null>(null);

export function useWorkspaceTabControls() {
  return use(WorkspaceTabsContext);
}

/** Re-renders only when the selected value changes, unlike `useWorkspaceTabs`. */
export function useWorkspaceTabsSelector<A>(
  select: (state: WorkspaceTabsState) => A,
): A | undefined {
  const controls = use(WorkspaceTabsContext);
  return useAtomValue(controls?.stateAtom ?? noWorkspaceTabsAtom, (state) =>
    state === null ? undefined : select(state),
  );
}

/** The whole tab state. Re-renders on every tab change, so tab panes use the selector instead. */
export function useWorkspaceTabs() {
  const controls = use(WorkspaceTabsContext);
  const state = useWorkspaceTabsSelector((current) => current);
  return useMemo(() => (controls && state ? { ...controls, state } : null), [controls, state]);
}

export function WorkspaceTabsProvider(props: {
  readonly children: ReactNode;
  readonly settingsOpen?: boolean;
  readonly initialTab?: WorkspaceTab;
  /** The chat a link opened the app with. */
  readonly initialThread?: ScopedThreadRef | null;
}) {
  const registry = useSourceRegistry();
  const [model] = useState(() =>
    createWorkspaceTabsModel({
      selectedTab: props.initialTab,
      openedPageAtom: props.initialThread ? homePageOfThread(props.initialThread) : null,
      preferencesAtom: mobilePreferencesAtom,
      personal: personalClient,
    }),
  );
  // Keeps the tab state alive without re-rendering this provider on each change.
  useAtomMount(model.resolved);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the active tab at reload time, including list-only Home
  useLayoutEffect(
    () => registerReloadTab(() => registry.get(model.resolved).selectedTab),
    [registry, model],
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const dispatch = (action: WorkspaceTabsAction) => {
    const next = workspaceTabsReducer(registry.get(model.resolved), action);
    Atom.batch(() => {
      registry.set(model.stored, next);
      if (action.type === "select") registry.set(model.opened, { pageAtom: null });
    });
    if (action.type !== "select") return;
    void savePreferences({
      navigationTab: action.tab,
      ...(isSharedSlotTab(action.tab) ? { sharedSlotTab: action.tab } : {}),
    });
  };
  const showTab = useEffectEvent((tab: WorkspaceTab | Atom.Atom<HomePage>) => {
    if (typeof tab === "string") dispatch({ type: "select", tab });
    else registry.set(model.opened, { pageAtom: tab });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- alerts and links reach the workspace from outside of React
  useLayoutEffect(() => registerWorkspaceTabs((tab) => showTab(tab)), []);
  const context = {
    stateAtom: model.resolved,
    dispatch,
    isTabActive: (tab: WorkspaceTab) => registry.get(model.resolved).selectedTab === tab,
    bottomClearance: 0,
    settingsOpen: props.settingsOpen ?? false,
    getScrollOffset: model.getScrollOffset,
    recordScrollOffset: model.recordScrollOffset,
    cancelSearch: (tab: WorkspaceSearchTab) => {
      model.recordScrollOffset(tab, registry.get(model.resolved).tabs[tab].searchEntryOffset);
      dispatch({ type: "cancel", tab });
    },
  };
  return <WorkspaceTabsContext value={context}>{props.children}</WorkspaceTabsContext>;
}
