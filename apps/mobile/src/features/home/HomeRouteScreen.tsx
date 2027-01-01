import { useAtomValue } from "@effect/atom-react";
import { uuidv4 } from "../../lib/uuid";
import { use, useEffect, useEffectEvent, useRef } from "react";
import { NativePrimaryColumnContext, useIsTabShown } from "../../native/v5-workspace-context";
import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useGT, useMessages } from "gt-react-native";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  exitThreadSelection,
  IDLE_THREAD_SELECTION,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import { useRememberThreadSearch } from "./useThreadSearchHistory";

import { useProjects } from "../../state/entities";
import { readNewThreadProject } from "../../state/new-thread-project";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  searchThreadShellsAtom,
  steadyNavigationThreadShellsAtom,
  useThreadListOnScreen,
} from "../../state/threads";
import { useLaunchingThreads, usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { useWorkspaceState } from "../../state/workspace";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { reviewPrompt } from "../app-store/reviewPrompt";
import { HomeScreen } from "./HomeScreen";
import { HomeSidebar } from "./HomeSidebar";
import { readHomePlace } from "@t3tools/client-runtime/home-place";
import { useShowsHomeSidebar } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useThreadsBesideProjects } from "../topicProjects/useTopicProjects";
import type { HomePage } from "../layout/workspace/navigation-tab-order";
import { HomePageScreen } from "./HomePageScreen";
import { ProjectGroupingModeContext } from "./home-list-options";
import {
  runWhenHomeCovered,
  useAtomValueWhileVisible,
  useHomeRouteVisible,
} from "./home-route-visibility";
import { usePendingTaskListActions } from "./usePendingTaskListActions";
import { useThreadListActions } from "./useThreadListActions";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { WORKSPACE_TAB_LABELS } from "../layout/workspace/navigation-tabs";
import { openSettings } from "../settings/settings-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListEmptyDetail } from "../layout/workspace/WorkspaceListEmptyDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { homeListFilterEnvironments } from "./home-list-filter-menu";

/**
 * A page of Home, or all of them in the sidebar where there is room for the open chat beside it.
 * A search takes its place with results, and leaves it where it was.
 */
export function HomeRouteScreen(props: { readonly page: HomePage }) {
  const { page } = props;
  const gt = useGT();
  const m = useMessages();
  const nativePrimaryColumn = use(NativePrimaryColumnContext);
  const { layout, setPrimarySidebarSearchQuery, startNewTask } = useAdaptiveWorkspaceLayout();
  const { primarySidebarSearchQuery } = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  const projects = useProjects();
  // Stop rebuilding the streaming thread list while Thread covers Home.
  const visible = useHomeRouteVisible();
  // Split views keep the thread open beside the list, so nothing marks the end of reading it.
  const listAlone = visible && !layout.usesSplitView;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the store for its rating sheet when a finished thread closes, and drops the ask if the list is covered first
  useEffect(() => (listAlone ? reviewPrompt.threadListShown() : undefined), [listAlone]);
  const searchTab = useWorkspaceTabsSelector((state) => state.tabs[page]);
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [androidSearchActive, setAndroidSearchActive] = useState(false);
  const searchQuery =
    Platform.OS === "android" ? primarySidebarSearchQuery : (searchTab?.query ?? localSearchQuery);
  const searchActive =
    Platform.OS === "android" ? androidSearchActive : searchTab?.searchMode === "active";
  // From the query, not its setters, which the native search bar and recents bypass. Results
  // read live rows, so the held list is off screen and catches up meanwhile.
  const searching = searchQuery.trim().length > 0;
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const isSidebar = useShowsHomeSidebar();
  // Every page says how to begin while there is nothing to show at all.
  const showsThreads =
    isSidebar ||
    page === "threads" ||
    searching ||
    (!catalogState.hasConnections && !catalogState.isLoadingConnections);
  useThreadListOnScreen(
    visible &&
      showsThreads &&
      !searching &&
      (!layout.usesSplitView || Boolean(nativePrimaryColumn)),
  );
  const threads = useThreadsBesideProjects(
    useLaunchingThreads(
      useAtomValueWhileVisible(
        searching ? searchThreadShellsAtom : steadyNavigationThreadShellsAtom,
        visible && showsThreads,
      ),
    ),
    searching,
  );
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const workspace = useWorkspaceTabControls();
  const wasSidebar = useRef(isSidebar);
  const showPlace = useEffectEvent(() => {
    const place = readHomePlace().page;
    // Under an open chat the page stays what it was, because another tab would open the chat anew.
    if (navigation.isFocused() && workspace?.isTabActive(page) === true && place !== page) {
      workspace.dispatch({ type: "select", tab: place });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- folding the phone, which is outside of React, shows the page with what the user was at in the sidebar
  useEffect(() => {
    const isFolding = wasSidebar.current && !layout.usesSplitView;
    wasSidebar.current = isSidebar;
    if (isFolding) showPlace();
  }, [isSidebar, layout.usesSplitView]);
  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const setSearchQuery = (query: string) => {
    if (Platform.OS === "android") setPrimarySidebarSearchQuery(query);
    else if (workspace) workspace.dispatch({ type: "query", query, tab: page });
    else setLocalSearchQuery(query);
  };
  const rememberQuery = useRememberThreadSearch();
  // Split layouts keep the query; only the stacked layout opens the thread over the list.
  // Android's search field keeps its own open state, which a cleared query would leave open.
  const clearsSearchOnOpen = Platform.OS !== "android" && !layout.usesSplitView;
  const selectThreadRoute = (params: ReactNavigation.RootParamList["Thread"]) => {
    rememberQuery(searchQuery);
    if (searchQuery !== "" && clearsSearchOnOpen && workspace)
      runWhenHomeCovered(() => workspace.cancelSearch(page));
    selectDetail({ name: "Thread", params });
  };
  const handleSelectThread = (thread: EnvironmentThreadShell) =>
    selectThreadRoute({ environmentId: String(thread.environmentId), threadId: String(thread.id) });
  const handleNewThreadOnBranch = (thread: EnvironmentThreadShell) => {
    selectThreadRoute({
      draft: {
        requestId: uuidv4(),
        environmentId: String(thread.environmentId),
        projectId: String(thread.projectId),
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      },
    });
  };

  const threadListActions = useThreadListActions();
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    setThreadAutoSettle,
    moveThread,
    renameThread,
    regenerateThreadTitle,
    unsettleThread,
  } = threadListActions;
  const pendingTasks = usePendingNewTasks();
  const { openPendingTask, confirmDeletePendingTask } =
    usePendingTaskListActions(selectThreadRoute);
  const machines = useAtomValue(
    threadListEnvironmentsAtom,
    (state) => state.machineByEnvironmentId,
  );
  const environments = homeListFilterEnvironments(workspaceEnvironments, machines);
  const projectGroupingMode = use(ProjectGroupingModeContext);
  const selectionResetKey = searchQuery.trim();
  const [lastSelectionResetKey, setLastSelectionResetKey] = useState(selectionResetKey);
  const resetSelection = lastSelectionResetKey !== selectionResetKey;
  if (resetSelection) {
    setLastSelectionResetKey(selectionResetKey);
  }
  const effectiveSelection =
    (resetSelection || !visible) && selection.active ? exitThreadSelection() : selection;
  if (effectiveSelection !== selection) {
    setSelection(effectiveSelection);
  }

  // Every tab of Home has the same sidebar, so only one that is shown needs it.
  const isTabShown = useIsTabShown();
  const [hasSidebar, setHasSidebar] = useState(false);
  if (hasSidebar !== isSidebar && (isTabShown || !isSidebar)) setHasSidebar(isSidebar);

  if (layout.usesSplitView && !nativePrimaryColumn) {
    return (
      <WorkspaceListEmptyDetail
        hasConnections={catalogState.hasConnections}
        onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
        onStartNewTask={startNewTask}
      />
    );
  }

  const HomeList = isSidebar ? HomeSidebar : HomeScreen;
  return (
    <>
      <WorkspaceListHeader
        accessibilityLabel={gt`${{ product: "T3 Code" }}, ${{ title: m(WORKSPACE_TAB_LABELS[page]) }}`}
        onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          onActiveChange: setAndroidSearchActive,
          placeholder: gt({ context: "search field placeholder" })`Search`,
          accessibilityLabel: gt`Search threads`,
        }}
      />

      <View className="flex-1">
        {page === "threads" || isSidebar ? null : (
          <HomePageScreen
            page={page}
            isVisible={visible && !showsThreads}
            isSearchOpen={searchActive}
            onSearch={setSearchQuery}
            onOpenThread={selectThreadRoute}
          />
        )}
        {showsThreads && hasSidebar === isSidebar ? (
          <View className={page === "threads" || isSidebar ? "flex-1" : "absolute inset-0"}>
            <HomeList
              // Folding the phone changes what is listed, so each of the two has a list of its own.
              key={isSidebar ? "sidebar" : "page"}
              page={page}
              bulkActions={threadListActions}
              catalogState={catalogState}
              environments={environments}
              onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
              onArchiveThread={archiveThread}
              onDeleteThread={confirmDeleteThread}
              onSettleThread={settleThread}
              onSnoozeThread={snoozeThread}
              onUnsnoozeThread={unsnoozeThread}
              onUnsettleThread={unsettleThread}
              onPinThread={pinThread}
              onUnpinThread={unpinThread}
              onSetThreadAutoSettle={setThreadAutoSettle}
              onMoveThread={moveThread}
              onRenameThread={renameThread}
              onRegenerateThreadTitle={regenerateThreadTitle}
              onOpenSettings={() => selectTab("settings")}
              onOpenThread={selectThreadRoute}
              onSearchQueryChange={setSearchQuery}
              onSelectThread={handleSelectThread}
              onSelectPendingTask={openPendingTask}
              onDeletePendingTask={confirmDeletePendingTask}
              onNewThreadOnBranch={handleNewThreadOnBranch}
              onNewThreadInGroup={(group, projectRef) =>
                selectThreadRoute({
                  draft: {
                    requestId: uuidv4(),
                    environmentId: String(projectRef.environmentId),
                    projectId: String(projectRef.projectId),
                    group,
                  },
                })
              }
              onNewThreadInProject={(folderProject) => {
                const project = readNewThreadProject(folderProject);
                selectThreadRoute({
                  draft: {
                    requestId: uuidv4(),
                    environmentId: String(project.environmentId),
                    projectId: String(project.id),
                    title: project.title,
                  },
                });
              }}
              onSelectionChange={setSelection}
              onStartNewTask={startNewTask}
              pendingTasks={pendingTasks}
              projectGroupingMode={projectGroupingMode}
              projects={projects}
              searchActive={searchActive}
              searchQuery={searchQuery}
              selection={effectiveSelection}
              threads={threads}
              visible={visible}
            />
          </View>
        ) : null}
      </View>
    </>
  );
}
