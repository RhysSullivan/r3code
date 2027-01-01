import { Keyboard } from "react-native";

import { appAtomRegistry } from "../../../state/atom-registry";
import { homeVisitsAtom, rememberHomePlace } from "@t3tools/client-runtime/home-place";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { isHomePage } from "./navigation-tab-order";
import { useWorkspaceTabControls } from "./WorkspaceTabsContext";
import type { WorkspaceTab } from "./workspace-tabs-state";

/** Opens a workspace tab, Settings included, from a tab bar, rail, toolbar or command. */
export function useSelectWorkspaceTab() {
  const dispatch = useWorkspaceTabControls()?.dispatch;
  const { layout, openWorkspaceTab } = useAdaptiveWorkspaceLayout();
  return (tab: WorkspaceTab | "settings") => {
    Keyboard.dismiss();
    // The sidebar has every page of Home, so there the tab stands for its part of it.
    if (layout.usesSplitView && isHomePage(tab)) {
      rememberHomePlace({ page: tab, row: null, by: 0 });
      appAtomRegistry.update(homeVisitsAtom, (visits) => visits + 1);
    }
    openWorkspaceTab(tab);
    if (tab !== "settings") dispatch?.({ type: "select", tab });
  };
}
