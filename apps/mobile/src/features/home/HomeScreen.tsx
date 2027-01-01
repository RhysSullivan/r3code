import { showProjectChatEnd } from "../topicProjects/showProjectChatEnd";
import {
  createListedThreadGroupsCache,
  createThreadGroupDestinationsCache,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadGroupHeadingPermissions,
  threadListRowsAreEqual,
} from "@t3tools/client-runtime/state/thread-list";
import { useGT, useMessages } from "gt-react-native";

import { usePaneRole } from "../../components/ui/Pane";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { RecentSearchList } from "./RecentSearchList";
import { useActiveNewTask } from "../../state/active-new-task";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { ThreadMoveDestination } from "../threads/threadOrder";
import type { LegendListRef, LegendListState } from "@legendapp/list/react-native";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { THREAD_LIST_ROW_LAYOUT } from "../threads/threadListAnimations";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import type { ThreadSelectionState } from "@t3tools/client-runtime/state/thread-selection";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import type { LowerHomeSection } from "@t3tools/client-runtime/home-sections";
import { useAtomValue } from "@effect/atom-react";
import { use, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  Platform,
  View,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { cn } from "../../lib/cn";
import { EmptyState } from "../../components/ui/EmptyState";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import type { WorkspaceEnvironment, WorkspaceState } from "../../state/workspaceModel";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { launchIsSettled, whenLaunchSettled } from "../../lib/launchSettled";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import {
  NativePrimaryColumnContext,
  NativeWorkspaceTabActivityContext,
} from "../../native/v5-workspace-context";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useWorkspaceListEmptyTopInset } from "../layout/workspace/workspace-list-insets";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useThreadListSearchMatches } from "../threads/useThreadListSearchMatches";
import {
  useThreadListProjectFolders,
  useThreadList,
  useThreadListSnoozePresets,
} from "../threads/useThreadList";
import { useSidebarRowThreadKey } from "../threads/useSidebarRowThreadKey";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useSearchScrollRestoration } from "../layout/workspace/useSearchScrollRestoration";
import { ThreadJumpHintBadge } from "../keyboard/ThreadJumpHintBadge";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { usePendingThreadOrder } from "../../state/thread-order";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { threadListEnvironmentsAtom, threadListSnoozePresetsAtom } from "../../state/presentation";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { useThreadRowLayout, useThreadSwipes } from "../threads/thread-row-layout";
import {
  renderThreadListProjectFolderRow,
  ThreadListGroupHeader,
  ThreadListPendingRow,
  ThreadListRow,
  ThreadListShowMoreRow,
  ThreadListWorkingShelfHeader,
} from "../threads/thread-list-items";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import {
  isThreadListRowItem,
  type ThreadListRowItem,
  type ThreadListShowMoreItem,
  threadListShowMoreItem,
} from "../threads/threadList";
import {
  insertThreadListShelfSpacer,
  ThreadListShelfSpacer,
  useThreadListShelfAnchor,
  type ThreadListShelfSpacerItem,
} from "../threads/thread-list-shelf-anchor";
import { useThreadListScrollAnchor } from "../threads/thread-list-scroll-anchor";
import { useThreadListShelfPreferences } from "../threads/use-thread-list-shelf-preferences";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";
import {
  buildHomeProjectScopes,
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
} from "./homeThreadList";
import { createSwipeRowActivation } from "./swipe-row-activation";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "./thread-swipe-actions";
import { useFabScroll } from "./FabScrollContext";
import { settleLaunchSplashHomeRows, useLaunchSplashHold } from "./home-launch-splash";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { deriveHomeEmptyState } from "./home-empty-state";
import {
  useHasTopicProjects,
  useTopicProjectChangesRefresh,
  useTopicProjectsRefresh,
} from "../topicProjects/useTopicProjects";
import type { OpenThread } from "./HostPressurePill";
import type { RowSwipe } from "../activity/ActivityRow";
import { HomePageAction, HomePageTitle } from "./HomePageTitle";
import { renderHomeScrollView } from "./homeScrollView";
import { PutAwayHeading, PutAwayPageAction, ThreadsPutAwayContext } from "./PutAway";
import { useStaysAtTop } from "./useStaysAtTop";
import {
  isSectionItem,
  type SectionItem,
  sectionRowKey,
  withSections,
} from "@t3tools/client-runtime/home-section-items";
import {
  homeVisitsAtom,
  readHomePlace,
  rememberHomePlace,
} from "@t3tools/client-runtime/home-place";
import { SECTION_TITLE_HEIGHT } from "@t3tools/client-runtime/home-section-places";
import { PROJECTS_ROW, rowAtTop, scrollToRow } from "./sidebar/homePlace";
import { ProjectsSection } from "./sidebar/ProjectsSection";
import { SIDEBAR_FOOTER_HEIGHT, SidebarFooter } from "./sidebar/SidebarFooter";
import { type HomeSections, LowerSectionTitle, SectionListRow } from "./sidebar/useHomeSections";
import { useSectionPlaces } from "./sidebar/useSectionPlaces";
import { useHomeInsets } from "./useHomeInsets";
import { useAgentGroupFeed } from "../agentGroups/agentGroupsApi";
import type { HomePage } from "../layout/workspace/navigation-tab-order";
import { ThreadUndoNotice } from "./ThreadUndoNotice";
import {
  useThreadListSelection,
  type BulkThreadListHandlers,
} from "../threads/ThreadListSelectionBar";

export interface HomeScreenProps {
  /** Whose search this shows, unless it is the page of the threads itself. */
  readonly page: HomePage;
  /** What stands around the threads where this is the sidebar with all of Home. */
  readonly sections?: HomeSections;
  /** Whether this list is the one on screen; see `useHomeRouteVisible`. */
  readonly visible: boolean;
  readonly selection: ThreadSelectionState;
  readonly onSelectionChange: (
    next: ThreadSelectionState | ((current: ThreadSelectionState) => ThreadSelectionState),
  ) => void;
  readonly bulkActions: BulkThreadListHandlers;
  readonly onOpenThread: OpenThread;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** Of `projects`, for the selected environment and grouping. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly catalogState: WorkspaceState;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
  readonly searchActive?: boolean;
  readonly searchQuery: string;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onAddConnection: () => void;
  readonly onOpenSettings: () => void;
  readonly onStartNewTask: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (
    thread: EnvironmentThreadShell,
    snoozedUntil: string,
  ) => Promise<boolean>;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSetThreadAutoSettle: (
    thread: EnvironmentThreadShell,
    enabled: boolean,
  ) => Promise<boolean>;
  readonly onMoveThread: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => Promise<boolean>;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onNewThreadInGroup: (group: ThreadGroup, projectRef: ScopedProjectRef) => void;
}

const ESTIMATED_THREAD_LIST_ROW_HEIGHT = 72;

type HomeListItem =
  | ThreadListRowItem
  | ThreadListShelfSpacerItem
  | ThreadListShowMoreItem
  | SectionItem;
// Rows away from the viewport skip their swipe actions (see
// swipe-row-activation), so render further ahead: a fast fling then reaches
// rows that are already built instead of rows still being rebuilt.
const THREAD_LIST_DRAW_DISTANCE = 1_000;
// At launch the rows ahead would hold back the first frame, and then the first touches: they come
// after it, about six at a time.
const LAUNCH_DRAW_DISTANCE_STEP = 250;
const LAUNCH_DRAW_DISTANCE_STEP_MS = 100;

function useLaunchDrawDistance(): number {
  const [distance, setDistance] = useState(() =>
    launchIsSettled() ? THREAD_LIST_DRAW_DISTANCE : 0,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- grows the list's buffer on a timer once the native splash, outside React, is gone
  useEffect(() => {
    if (distance >= THREAD_LIST_DRAW_DISTANCE) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    void whenLaunchSettled().then(() => {
      if (!active) return;
      timer = setTimeout(
        () => setDistance(distance + LAUNCH_DRAW_DISTANCE_STEP),
        distance === 0 ? 0 : LAUNCH_DRAW_DISTANCE_STEP_MS,
      );
    });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [distance]);
  return distance;
}

interface ListScrollTarget {
  readonly index: number;
  readonly viewOffset: number;
}

const ANDROID_LIST_TOP_SPACER_HEIGHT = 16;

/** The row at the top of the list and how far it sits from the viewport's top edge. */
function createListScrollAnchor() {
  let anchor: { readonly key: string; readonly viewOffset: number } | null = null;
  let headerSize = ANDROID_LIST_TOP_SPACER_HEIGHT;
  return {
    setHeaderSize: (size: number) => {
      headerSize = size;
    },
    record: (state: LegendListState | undefined) => {
      const row = state?.data[state.start] as { readonly key: string } | undefined;
      if (!state || !row) return;
      // Row positions exclude the list header; the scroll offset includes it.
      const top = state.positionAtIndex(state.start) + headerSize;
      anchor = { key: row.key, viewOffset: top - state.scroll };
    },
    resolve: (rows: ReadonlyArray<{ readonly key: string }>): ListScrollTarget | undefined => {
      if (!anchor) return undefined;
      const key = anchor.key;
      const index = rows.findIndex((row) => row.key === key);
      return index < 0 ? undefined : { index, viewOffset: anchor.viewOffset };
    },
  };
}

function HomeTopContentSpacer() {
  return <View style={{ height: ANDROID_LIST_TOP_SPACER_HEIGHT }} />;
}

export function HomeScreen(props: HomeScreenProps) {
  const gt = useGT();
  const rowLayout = useThreadRowLayout();
  const threadSwipes = useThreadSwipes();
  const m = useMessages();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const workspace = useWorkspaceTabControls();
  const searchTab = useWorkspaceTabsSelector((state) => state.tabs[props.page]);
  // Search shows results alone, which are threads.
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const sections = hasSearchQuery ? undefined : props.sections;
  const scrollKey = props.sections === undefined ? props.page : "sidebar";
  const [initialScrollOffset] = useState(() => workspace?.getScrollOffset(scrollKey) ?? 0);
  const [scrollAnchor] = useState(createListScrollAnchor);
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  const contentBackground = sidebarSurface ? "bg-drawer" : "bg-screen";
  const containerClassName = cn(
    "flex-1",
    Platform.OS === "android" ? "bg-header" : contentBackground,
  );
  const columnMetrics = useNativeColumnLayoutMetrics();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const activeNewTask = useActiveNewTask();
  const sidebarRowThreadKey = useSidebarRowThreadKey(primaryColumn?.selectedThreadKey ?? null);
  const selectedThreadKey = activeNewTask ? null : sidebarRowThreadKey;
  const fullSwipeWidth = primaryColumn && columnMetrics ? columnMetrics.width - 20 : undefined;
  const queuedThreadKeys = useQueuedThreadKeys();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const homeScrollGesture = useNativeGesture();
  const insets = useSafeAreaInsets();
  const emptyTopInset = useWorkspaceListEmptyTopInset();
  const [noticeClearance, setNoticeClearance] = useState(0);
  const {
    list: listInsets,
    contentSides: contentSideInsets,
    iosBottomClearance,
  } = useHomeInsets(noticeClearance);
  const listTopInset = listInsets.top;
  const footerInset = columnMetrics?.safeArea.bottom ?? insets.bottom;
  const footerHeight = sections === undefined ? 0 : SIDEBAR_FOOTER_HEIGHT + footerInset;
  const listPaddingBottom = Math.max(listInsets.bottom, footerHeight);
  const searchEnvironmentIds = props.environments
    .filter((environment) => environment.connectionState === "connected")
    .map((environment) => environment.environmentId);
  const handleSwipeableWillOpen = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current !== methods) {
      openSwipeableRef.current?.close();
      openSwipeableRef.current = methods;
    }
  };

  const handleSwipeableClose = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current === methods) {
      openSwipeableRef.current = null;
    }
  };

  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const openThreadPullRequests = useOpenThreadPullRequests();
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    openSwipeableRef.current?.close();
    openThreadPullRequests(thread, pr);
  };
  const onFabScroll = useFabScroll();
  const listRef = useRef<LegendListRef>(null);
  const drawDistance = useLaunchDrawDistance();
  useStaysAtTop(listRef, listTopInset, () => workspace?.getScrollOffset(scrollKey) ?? 0);
  const searchMode = searchTab?.searchMode;
  const restoredOffset = searchTab?.scrollOffset;
  useSearchScrollRestoration(searchMode, () => {
    if (restoredOffset === undefined) return;
    void listRef.current?.scrollToOffset({
      offset: restoredOffset - listTopInset,
      animated: false,
    });
  });
  // Until then the list is at its top because it has just been made, not because the user is there.
  const hasReturned = useRef(false);
  const rememberPlace = () => {
    const list = listRef.current;
    if (!list || hasSearchQuery || !hasReturned.current || !props.visible || !tabActive) return;
    const row = rowAtTop(list, listTopInset);
    const rows: ReadonlyArray<HomeListItem> = list.getState().data;
    const item = row && rows.find(({ key }) => key === row.key);
    if (!row || !item) {
      const by = list.getState().scroll + listTopInset - SECTION_TITLE_HEIGHT;
      const isInProjects = sections !== undefined && by >= 0;
      rememberHomePlace({
        page: sections === undefined ? "threads" : "projects",
        row: isInProjects ? PROJECTS_ROW : null,
        by: isInProjects ? by : 0,
      });
    } else if (!isSectionItem(item)) {
      rememberHomePlace({ page: "threads", row: row.key, by: row.by });
    } else if (item.type === "section-row") {
      rememberHomePlace({ page: item.section, row: item.row.key, by: row.by });
    } else {
      const page = item.type === "section-title" ? item.section : "threads";
      rememberHomePlace({ page, row: null, by: 0 });
    }
  };
  const rowSwipe: RowSwipe = {
    fullSwipeWidth,
    simultaneousGesture: homeScrollGesture,
    onWillOpen: handleSwipeableWillOpen,
    onClose: handleSwipeableClose,
  };
  const { projects, projectGroupingMode } = props;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: null,
          projectGroupingMode,
        },
        m,
      ),
    [projects, projectGroupingMode, m],
  );
  const projectIconFallbacksByKey = useMemo(
    () => homeProjectIconFallbacksByKey(projectScopes),
    [projectScopes],
  );
  const projectByKey = useMemo(
    () =>
      new Map(
        projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project]),
      ),
    [projects],
  );

  const projectDisplayNameByKey = useMemo(
    () => homeProjectDisplayNamesByKey(projects, projectScopes),
    [projects, projectScopes],
  );
  const environmentLabelsById = useSavedEnvironmentLabels();
  const {
    search: threadSearch,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    environmentLabelById: searchEnvironmentLabelById,
  } = useThreadListSearchMatches({
    threads: props.threads,
    projects: props.projects,
    projectDisplayNameByKey,
    environmentLabelsById,
    environmentIds: searchEnvironmentIds,
    projectRefs: null,
    query: props.searchQuery,
    selectedThreadKey,
  });
  const handleSettleThread = props.onSettleThread;
  const handleSnoozeThread = props.onSnoozeThread;
  const handleUnsnoozeThread = props.onUnsnoozeThread;
  const handlePinThread = props.onPinThread;
  const handleMoveThread = props.onMoveThread;
  const handleUnpinThread = props.onUnpinThread;
  const handleSetThreadAutoSettle = props.onSetThreadAutoSettle;
  const handleRegenerateThreadTitle = props.onRegenerateThreadTitle;
  const handleRenameThread = props.onRenameThread;
  const handleDeleteThread = props.onDeleteThread;
  const handleUnsettleThread = props.onUnsettleThread;
  const [settledVisibleCount, setSettledVisibleCount] = useState(THREAD_LIST_SETTLED_INITIAL_COUNT);
  const settledResetKey = props.searchQuery.trim();
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  if (lastSettledResetKey !== settledResetKey) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_SETTLED_INITIAL_COUNT);
  }
  const {
    loaded: shelfPreferencesLoaded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    toggleWorkingShelf,
    toggleProjectFolder,
  } = useThreadListShelfPreferences();
  const [wantsPutAway, setWantsPutAway] = useState(false);
  const [readListedThreadGroups] = useState(createListedThreadGroupsCache);
  const listedThreadGroups = readListedThreadGroups(props.threads);
  const {
    projectFolders,
    scopeByKey: folderScopeByKey,
    toggleShowAll: toggleProjectFolderShowAll,
    resolveNewThreadProject,
  } = useThreadListProjectFolders({
    enabled: boringSidebarEnabled,
    projectScopes,
    threads: props.threads,
    collapsedKeys: collapsedProjectFolderKeys,
    selectedThreadKey,
  });
  useTopicProjectsRefresh(props.visible);
  useTopicProjectChangesRefresh();
  const now = useThreadListNow(props.threads);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    titleRegenerationEnvironmentIds,
  } = listEnvironments;
  const snoozePresetsByEnvironmentId = useAtomValue(threadListSnoozePresetsAtom);
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const [readGroupDestinations] = useState(createThreadGroupDestinationsCache);
  const groupDestinationsOf = readGroupDestinations({
    threads: props.threads,
    projectLabel: (projectRef) => {
      const key = scopedProjectKey(projectRef.environmentId, projectRef.projectId);
      const project = projectByKey.get(key);
      return project &&
        project.archivedAt == null &&
        props.environments.some(
          (environment) =>
            environment.environmentId === projectRef.environmentId &&
            environment.connectionState === "connected",
        ) &&
        rowPermissionsByEnvironmentId.get(projectRef.environmentId)?.canGroupThreads === true
        ? (projectDisplayNameByKey.get(key) ?? project.title)
        : null;
    },
    environmentLabel: (environmentId) => environmentLabelsById.get(environmentId) ?? null,
  });
  const { minute: snoozePresetMinute, presetsByEnvironment: resolvedSnoozePresets } =
    useThreadListSnoozePresets(snoozePresetsByEnvironmentId, now);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const pendingOrder = usePendingThreadOrder();
  const {
    layout: threadListLayout,
    items: threadListItems,
    contentOnlyThreadKeys,
    olderSettledShelf,
    olderSettledFailed,
    hasPutAway,
    showsPutAway,
  } = useThreadList({
    threads: props.threads,
    pendingTasks: props.pendingTasks,
    environmentId: null,
    projectRefs: null,
    searchQuery: props.searchQuery,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    ...(searchEnvironmentLabelById === undefined
      ? {}
      : { environmentLabelById: searchEnvironmentLabelById }),
    settlementEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    queuedThreadKeys,
    settledLimit: settledVisibleCount,
    now,
    pendingOrder,
    shelfPreferencesLoaded,
    workingShelfEnabled,
    workingShelfExpanded,
    projectFolders,
    wantsPutAway,
    selectedThreadKey,
    toggledGroupKeys,
  });
  // Called as `props.onSelectThread(...)`, the compiler would cache this handler on the whole
  // props object, which is new on every render of Home's parent.
  const { onSelectThread, onNewThreadInProject } = props;
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const selectThread = (thread: EnvironmentThreadShell) => {
    const key = threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id });
    const messageId = contentOnlyThreadKeys.has(key)
      ? threadSearchMatchByKey.get(key)?.messageId
      : undefined;
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    } else {
      showProjectChatEnd(scopedThreadKey(thread.environmentId, thread.id));
    }
    onSelectThread(thread);
  };
  const visibleThreads = threadListItems.flatMap((item) =>
    item.type === "list-thread" ? [item.item.thread] : [],
  );
  const { selectionMode, selectedThreadKeys, startSelection, toggleSelection, selectionBar } =
    useThreadListSelection({
      selection: props.selection,
      onSelectionChange: props.onSelectionChange,
      visibleThreads,
      active: props.visible,
      now,
      listEnvironments,
      rowPermissionsByEnvironmentId,
      resolvedSnoozePresets,
      queuedThreadKeys,
      actions: props.bulkActions,
      onBeforeEnterSelection: () => openSwipeableRef.current?.close(),
    });
  // With projects, group chats or threads put away, Home has more to show than how to begin.
  const hasTopicProjects = useHasTopicProjects();
  const hasGroupChats = useAgentGroupFeed().items.length > 0;
  const showsTitle = !hasSearchQuery && sections === undefined;
  const showsTitleAlone = (hasTopicProjects || hasGroupChats || hasPutAway) && !hasSearchQuery;
  const hasAnyThreads =
    showsTitleAlone ||
    props.threads.some((thread) => thread.archivedAt === null) ||
    props.pendingTasks.length > 0 ||
    threadListLayout.settledCount > 0 ||
    (boringSidebarEnabled &&
      (props.projects.some((project) => project.pinnedAt != null && project.archivedAt == null) ||
        (threadListLayout.projectFolders?.length ?? 0) > 0));
  const listMounted =
    hasAnyThreads && (Platform.OS !== "android" || threadListItems.length > 0 || showsTitleAlone);
  const putAway = hasPutAway ? { isShown: showsPutAway, show: setWantsPutAway } : null;
  const showsOlderThreads = showsPutAway && threadListLayout.hiddenSettledCount > 0;
  // One page past the rows shown, so asking twice for the same page changes nothing.
  const loadOlderThreads = () => {
    if (showsOlderThreads)
      setSettledVisibleCount(
        threadListLayout.settledCount -
          threadListLayout.hiddenSettledCount +
          THREAD_LIST_SETTLED_PAGE_COUNT,
      );
  };
  const loadMoreOf = (section: LowerHomeSection) => {
    if (sections?.folded.includes(section)) return;
    if (section === "threads") loadOlderThreads();
    else sections?.[section].loadMore();
  };
  const threadRows: ReadonlyArray<ThreadListRowItem | ThreadListShowMoreItem> = showsOlderThreads
    ? [...threadListItems, threadListShowMoreItem(olderSettledShelf.loading, olderSettledFailed)]
    : threadListItems;
  const listEmpty =
    hasSearchQuery && threadSearch.isPending ? (
      <EmptyState
        title={gt`Searching thread messages…`}
        detail={gt`Looking for "${{ query: props.searchQuery }}" in messages.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery && threadSearch.failed ? (
      <EmptyState
        title={gt`Search failed`}
        detail={gt`Couldn't search messages for "${{ query: props.searchQuery }}". Change the search to try again.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery ? (
      <EmptyState
        title={gt`No results`}
        detail={gt`No threads matching "${{ query: props.searchQuery }}".`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : (
      <EmptyState
        title={gt`No threads yet`}
        detail={gt`Create a task to start a new coding session.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    );

  // Rows inset their own content, so the card needs the same inset to clear the edges.
  const noThreads = hasPutAway ? null : (
    <View className={sidebarSurface ? "px-3" : "px-5"}>{listEmpty}</View>
  );
  const listsGroupChats = sections !== undefined && sections.rows.groupChats !== null;
  // The shelves stand at the lower edge only where nothing comes after them.
  const shelvedRows =
    listsGroupChats || showsPutAway ? threadRows : insertThreadListShelfSpacer(threadRows);
  const homeListItems: ReadonlyArray<HomeListItem> =
    sections === undefined
      ? shelvedRows
      : withSections({ ...sections.rows, threads: shelvedRows, folded: sections.folded });
  // Android unmounts the list for an empty search. A remount measures rows afresh, so a pixel
  // offset drifts; anchor on the row that was at the top when returning to the unfiltered list.
  const [lastListMounted, setLastListMounted] = useState(listMounted);
  const [remountScrollIndex, setRemountScrollIndex] = useState<ListScrollTarget | undefined>();
  if (lastListMounted !== listMounted) {
    setLastListMounted(listMounted);
    setRemountScrollIndex(
      listMounted && Platform.OS === "android" && !hasSearchQuery
        ? scrollAnchor.resolve(homeListItems)
        : undefined,
    );
  }
  const sectionPlaces = useSectionPlaces({
    listRef,
    isOn: listMounted && sections !== undefined,
    topInset: listTopInset,
    bottomInset: listPaddingBottom,
    onNearEnd: (section) => loadMoreOf(section),
    newestNotification: sections?.notifications.newestKey,
    onShowsNewest: (showsNewest) => sections?.setShowsNewest(showsNewest),
    onMoved: rememberPlace,
  });
  const { places, isBelow, goTo } = sectionPlaces;
  // After the places: reading them in a handler above their own line costs the compiler's cache of the
  // row activation and of renderItem, and then every render draws every visible row.
  const swipeRowActivation = createSwipeRowActivation();
  const activateVisibleRows = (rows: ReadonlyArray<HomeListItem>) => {
    const state = listRef.current?.getState();
    if (state === undefined || !(state.end >= 0)) return;
    swipeRowActivation.activate(
      rows.slice(Math.max(0, state.start - 2), state.end + 3).map((row) => row.key),
    );
  };
  // Status-bar, accessibility and programmatic scrolls bypass the gate; activate visible rows after settling.
  const activationTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the row activation timer on unmount
  useEffect(() => () => clearTimeout(activationTimerRef.current), []);
  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onFabScroll?.(event);
    // A shrinking result list clamps the offset; keep the pre-search position for the list's remount.
    if (!hasSearchQuery) {
      workspace?.recordScrollOffset(
        scrollKey,
        Math.max(0, event.nativeEvent.contentOffset.y + listTopInset),
      );
      if (Platform.OS === "android") scrollAnchor.record(listRef.current?.getState());
      rememberPlace();
      sectionPlaces.sync();
    }
    clearTimeout(activationTimerRef.current);
    activationTimerRef.current = setTimeout(
      () => activateVisibleRows(listRef.current?.getState().data ?? []),
      200,
    );
  };
  const trackListTouches = (event: GestureResponderEvent, started: boolean) => {
    const { changedTouches, touches } = event.nativeEvent;
    swipeRowActivation.trackTouches(
      started ? changedTouches.map((touch) => String(touch.identifier)) : [],
      touches.map((touch) => String(touch.identifier)),
    );
  };
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: handleListScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });
  // Not the whole of `sections`, which changes with every notification and would redraw the threads.
  const { folded: foldedSections, fold: foldSection } = sections ?? {};
  const toggleSection = (section: LowerHomeSection) => {
    if (foldedSections === undefined || foldSection === undefined) return;
    const folds = !foldedSections.includes(section) && !isBelow(section);
    foldSection(section, folds);
    if (section === "threads" && folds) setWantsPutAway(false);
    // Out of sight, or folded away: the title leads there.
    if (!folds) goTo(section);
  };
  const returnToPlace = () => {
    const list = listRef.current;
    const { page, row, by } = readHomePlace();
    if (!list || hasSearchQuery) return;
    if (props.sections === undefined) {
      if (page === "threads" && row !== null) scrollToRow(list, row, by);
      return;
    }
    if (page === "projects") {
      const offset = row === null ? 0 : SECTION_TITLE_HEIGHT + by;
      void list.scrollToOffset({ offset: offset - listTopInset, animated: false });
      return;
    }
    const key = row === null || page === "threads" ? row : sectionRowKey(page, row);
    if (key === null || !scrollToRow(list, key, by)) goTo(page);
  };
  const visits = useAtomValue(homeVisitsAtom);
  const isShownSidebar = props.sections !== undefined && props.visible && tabActive;
  const returnToPlaceLatest = useEffectEvent(returnToPlace);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each workspace tab has a native list of its own, which takes over where the user was in the last one
  useEffect(() => {
    if (isShownSidebar) returnToPlaceLatest();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a tap on a tab leads to its part of the sidebar, also when that is already on screen
  }, [isShownSidebar, visits]);
  const shelfAnchor = useThreadListShelfAnchor({
    listRef,
    listMounted,
    estimatedItemSize: ESTIMATED_THREAD_LIST_ROW_HEIGHT,
    nativeTopInset: Platform.OS === "ios" ? listTopInset : 0,
    paddingBottom: listPaddingBottom,
    hasShelves: shelvedRows !== threadRows,
  });
  const { bindContainer, maintainVisibleContentPosition } = useThreadListScrollAnchor(
    homeListItems,
    props.visible &&
      !hasSearchQuery &&
      (searchMode === undefined || searchMode === "resting") &&
      pendingOrder === null &&
      activeNewTask === null &&
      shelfPreferencesLoaded,
    () => listRef.current?.getState(),
    sectionPlaces.sectionInSight,
  );
  const jumpHintByKey = useThreadJumpShortcuts(
    threadListItems,
    props.visible && tabActive,
    selectThread,
    props.onSelectPendingTask,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the list's visible range after commit to enable swipe gestures on those rows
  useEffect(() => {
    if (swipeEnabled) activateVisibleRows(homeListItems);
  }, [activateVisibleRows, homeListItems, swipeEnabled]);

  const homeItemsAreEqual = (previous: HomeListItem, item: HomeListItem): boolean => {
    if (previous.type === "list-shelf-spacer" && item.type === "list-shelf-spacer") {
      return true;
    }
    if (previous.type === "list-show-more" && item.type === "list-show-more") {
      return previous.state === item.state;
    }
    if (isSectionItem(previous) && isSectionItem(item)) return previous.key === item.key;
    if (isThreadListRowItem(previous) && isThreadListRowItem(item)) {
      return threadListRowsAreEqual(previous, item);
    }
    return false;
  };

  const renderItem = ({ item }: { readonly item: HomeListItem }) => {
    // Pending rows place their own hint, below the section divider they may start with.
    const jumpHint = item.type === "list-pending" ? undefined : jumpHintByKey?.get(item.key);
    // Always a fragment, so the hint coming and going never remounts the row under it.
    return (
      <>
        {renderRow(item)}
        {jumpHint ? <ThreadJumpHintBadge label={jumpHint} /> : null}
      </>
    );
  };
  const renderRow = (item: HomeListItem) => {
    if (item.type === "list-shelf-spacer") {
      return <ThreadListShelfSpacer store={shelfAnchor.store} />;
    }
    if (isSectionItem(item)) {
      return (
        <SectionListRow
          item={item}
          swipe={rowSwipe}
          onToggle={toggleSection}
          noThreads={noThreads}
        />
      );
    }
    if (item.type === "list-show-more") {
      return (
        <ThreadListShowMoreRow
          pane={sidebarSurface ? "sidebar" : "screen"}
          {...(item.state === undefined ? {} : { state: item.state })}
          onPress={olderSettledShelf.retry}
        />
      );
    }
    if (item.type === "list-pending") {
      const pendingScopeKey = scopedProjectKey(
        item.pendingTask.environmentId,
        item.pendingTask.projectId,
      );
      return (
        <ThreadListPendingRow
          pane={sidebarSurface ? "sidebar" : "screen"}
          pendingTask={item.pendingTask}
          rowLayout={rowLayout}
          selected={
            activeNewTask?.pendingKey === item.pendingTask.key ||
            (item.pendingTask.kind === "pending" &&
              scopedThreadKey(item.pendingTask.environmentId, item.pendingTask.message.threadId) ===
                selectedThreadKey)
          }
          project={projectByKey.get(pendingScopeKey) ?? null}
          projectDisplayName={projectDisplayNameByKey.get(pendingScopeKey) ?? null}
          projectIconFallbacks={projectIconFallbacksByKey.get(pendingScopeKey)}
          environmentLabel={
            environmentLabelsById.size > 1
              ? (environmentLabelsById.get(item.pendingTask.environmentId) ?? null)
              : null
          }
          environmentMachine={machineByEnvironmentId.get(item.pendingTask.environmentId)}
          showPendingDivider={item.showPendingDivider}
          jumpHint={jumpHintByKey?.get(item.key)}
          showTrailingDivider={item.showTrailingDivider}
          onSelectPendingTask={props.onSelectPendingTask}
          onDeletePendingTask={props.onDeletePendingTask}
          fullSwipeWidth={fullSwipeWidth}
          onSwipeableClose={handleSwipeableClose}
          onSwipeableWillOpen={handleSwipeableWillOpen}
          simultaneousSwipeGesture={homeScrollGesture}
          activationKey={item.key}
        />
      );
    }
    if (item.type === "list-group") {
      return (
        <ThreadListGroupHeader
          heading={item.heading}
          sharedWakeLabelText={item.sharedWakeLabelText}
          {...threadGroupHeadingPermissions({
            heading: item.heading,
            canOperate: (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread === true,
            canTriage: (id) => {
              const permissions = rowPermissionsByEnvironmentId.get(id);
              return permissions?.canOperateThread === true || permissions?.triageOnly === true;
            },
            pinningEnvironmentIds,
            settlementEnvironmentIds,
            snoozeEnvironmentIds,
          })}
          snoozePresets={resolvedSnoozePresets.get(item.heading.environmentIds[0]!)}
          snoozePresetSettings={snoozePresetsByEnvironmentId.get(item.heading.environmentIds[0]!)}
          actions={props.bulkActions}
          newThreadDestinations={groupDestinationsOf(item.heading.group.id)}
          onNewThreadInGroup={props.onNewThreadInGroup}
          onToggle={toggleThreadGroup}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-project-folder" || item.type === "list-project-folder-more") {
      return renderThreadListProjectFolderRow({
        item,
        scopeByKey: folderScopeByKey,
        resolveNewThreadProject: (scope) =>
          resolveNewThreadProject(
            scope,
            (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread ?? false,
          ),
        onNewThreadInProject,
        onToggle: toggleProjectFolder,
        onToggleShowAll: toggleProjectFolderShowAll,
        pane: sidebarSurface ? "sidebar" : "screen",
      });
    }
    if (item.type === "list-working-shelf") {
      return (
        <ThreadListWorkingShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleWorkingShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-snoozed-shelf") {
      return <PutAwayHeading pane={sidebarSurface ? "sidebar" : "screen"} of="snoozed" />;
    }
    if (item.type === "list-settled-shelf") {
      return <PutAwayHeading pane={sidebarSurface ? "sidebar" : "screen"} of="settled" />;
    }
    const thread = item.item.thread;
    const threadKey = scopedThreadKey(thread.environmentId, thread.id);
    const searchMatchKey = threadSearchMatchKey({
      environmentId: thread.environmentId,
      threadId: thread.id,
    });
    // Only rows listed for their messages show one and open at it.
    const searchMatch = contentOnlyThreadKeys.has(searchMatchKey)
      ? threadSearchMatchByKey.get(searchMatchKey)
      : undefined;
    const rowPermissions =
      rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
    return (
      <ThreadListRow
        threadSwipes={threadSwipes}
        rowLayout={rowLayout}
        pane={sidebarSurface ? "sidebar" : "screen"}
        selected={threadKey === selectedThreadKey}
        selectionMode={selectionMode}
        multiSelected={selectedThreadKeys.has(threadKey)}
        onStartMultiSelect={startSelection}
        onToggleMultiSelect={toggleSelection}
        fullSwipeWidth={fullSwipeWidth}
        onNewThreadOnBranch={props.onNewThreadOnBranch}
        thread={thread}
        variant={item.item.variant}
        outline={item.item.outline}
        groupEnd={item.item.groupEnd}
        groupActive={item.item.groupActive}
        canGroupThreads={rowPermissions.canGroupThreads}
        captainsEnabled={rowPermissions.captainsEnabled}
        threadGroups={listedThreadGroups}
        hasQueuedMessages={item.hasQueuedMessages}
        snoozed={item.item.snoozed}
        pinned={item.item.pinned}
        wokeAt={item.item.wokeAt}
        snoozePresetMinute={snoozePresetMinute}
        resolvedSnoozePresets={resolvedSnoozePresets.get(thread.environmentId)}
        snoozeWakeLabelText={item.snoozeWakeLabelText}
        timeLabel={item.timeLabel}
        showTrailingDivider={item.showTrailingDivider}
        project={projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null}
        projectDisplayName={
          projectDisplayNameByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ??
          null
        }
        projectIconFallbacks={projectIconFallbacksByKey.get(
          scopedProjectKey(thread.environmentId, thread.projectId),
        )}
        providerInstance={resolveProviderInstance(thread)}
        providers={providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={
          environmentLabelsById.size > 1
            ? (environmentLabelsById.get(thread.environmentId) ?? null)
            : null
        }
        environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
        searchMatch={searchMatch}
        // Only rows that show the query get it, so a new one does not render the others.
        searchQuery={searchMatch ? threadSearch.query : ""}
        onSelectThread={selectThread}
        onOpenThreadPullRequests={handleOpenThreadPullRequests}
        onDeleteThread={handleDeleteThread}
        onArchiveThread={props.onArchiveThread}
        onRenameThread={handleRenameThread}
        onRegenerateThreadTitle={handleRegenerateThreadTitle}
        titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
        canOperateThread={rowPermissions.canOperateThread}
        triageOnly={rowPermissions.triageOnly}
        canShareWithGuest={rowPermissions.canShareWithGuest}
        canMoveThreads={rowPermissions.canMoveThreads}
        settlementSupported={snoozePresetsByEnvironmentId.has(thread.environmentId)}
        onSettleThread={handleSettleThread}
        snoozeSupported={snoozePresetsByEnvironmentId.has(thread.environmentId)}
        snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
        pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
        autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
        reorderSupported={item.reorderSupported}
        canMoveUp={item.canMoveUp}
        canMoveDown={item.canMoveDown}
        onSnoozeThread={handleSnoozeThread}
        onUnsnoozeThread={handleUnsnoozeThread}
        onUnsettleThread={handleUnsettleThread}
        onPinThread={handlePinThread}
        onUnpinThread={handleUnpinThread}
        onSetThreadAutoSettle={handleSetThreadAutoSettle}
        onMoveThread={handleMoveThread}
        onSwipeableClose={handleSwipeableClose}
        onSwipeableWillOpen={handleSwipeableWillOpen}
        simultaneousSwipeGesture={homeScrollGesture}
        activationKey={item.key}
      />
    );
  };
  const keyExtractor = (item: HomeListItem) => item.key;

  // A hidden list gets no layout, so it never reports its rows as laid out.
  const hasRowsToLayOut = props.visible && hasAnyThreads && threadListItems.length > 0;
  // Until the sidebar column measures itself, Home lays out with the screen's insets (the unfolded
  // Duo's bar edge), then jumps. The column reports presented only after that, so check the tab.
  const awaitsColumnInsets =
    sidebarSurface && tabActive && usesNativeWorkspaceColumns && columnMetrics === null;
  useLaunchSplashHold(hasRowsToLayOut || awaitsColumnInsets);
  const discovering = useAtomValue(
    relayEnvironmentDiscovery.stateValueAtom,
    (state) => !props.catalogState.hasConnections && state.refreshing,
  );
  const emptyState = deriveHomeEmptyState(
    discovering ? { ...props.catalogState, isLoadingConnections: true } : props.catalogState,
    props.projects.length,
    m,
  );
  const bottomNotice = (
    <ThreadUndoNotice
      visible={props.visible}
      isAside={sidebarSurface && tabActive}
      onOpenThread={props.onOpenThread}
      onClearanceChange={setNoticeClearance}
      coveredBelow={footerHeight}
      selectionBar={selectionBar}
    />
  );

  const recentSearchesOverlay = (
    <RecentSearchList
      active={Boolean(props.searchActive) && !hasSearchQuery}
      onSelect={props.onSearchQueryChange}
      surface={sidebarSurface ? "drawer" : "screen"}
      contentInsetAdjustmentBehavior="never"
      contentInset={Platform.OS === "ios" ? { top: listTopInset } : undefined}
      contentContainerStyle={{
        paddingTop: 8,
        paddingBottom: listPaddingBottom,
        paddingLeft: contentSideInsets?.left ?? 0,
        paddingRight: contentSideInsets?.right ?? 0,
      }}
    />
  );

  const sidebarFooter = sections === undefined ? null : <SidebarFooter bottomInset={footerInset} />;

  if (!hasAnyThreads) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface={sidebarSurface ? "drawer" : "screen"}>
          <View className="flex-1">
            <View
              className={cn(
                "flex-1 items-center justify-center px-8",
                Platform.OS !== "android" && contentBackground,
              )}
              style={{
                paddingBottom:
                  Platform.OS === "ios" ? iosBottomClearance : Math.max(insets.bottom, 24),
                paddingTop: emptyTopInset,
                paddingLeft: 32 + (contentSideInsets?.left ?? 0),
                paddingRight: 32 + (contentSideInsets?.right ?? 0),
              }}
            >
              <View className="w-full max-w-[430px]">
                <EmptyState
                  title={emptyState.title}
                  detail={emptyState.detail}
                  actionLabel={emptyState.showsAddEnvironment ? gt`Add environment` : undefined}
                  onAction={emptyState.showsAddEnvironment ? props.onAddConnection : undefined}
                  action={
                    Platform.OS === "android" && emptyState.showsAddEnvironment ? (
                      <FloatingActionButton
                        label={gt`Add environment`}
                        icon="plus"
                        variant="extended"
                        tone="primary"
                        onPress={props.onAddConnection}
                      />
                    ) : undefined
                  }
                  variant="plain"
                />
                {emptyState.loading ? (
                  <View className="mt-4 items-center">
                    <AppActivityIndicator colorClassName="accent-icon-muted" />
                  </View>
                ) : null}
              </View>
            </View>
            {recentSearchesOverlay}
            {sidebarFooter}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  const topSpacer = Platform.OS === "ios" ? undefined : <HomeTopContentSpacer />;

  const listHeader = (
    <>
      {topSpacer}
      {showsTitle ? (
        <HomePageTitle
          pane={sidebarSurface ? "sidebar" : "screen"}
          action={
            <>
              <PutAwayPageAction
                pane={sidebarSurface ? "sidebar" : "screen"}
                putAway={putAway}
                backLabel={gt`Back to threads`}
                testID="threads-put-away"
              />
              <HomePageAction
                pane={sidebarSurface ? "sidebar" : "screen"}
                label={gt`New thread`}
                testID="threads-new"
                onPress={props.onStartNewTask}
              />
            </>
          }
        >
          {gt`Threads`}
        </HomePageTitle>
      ) : null}
      {sections === undefined ? null : (
        <ProjectsSection
          isFolded={sections.folded.includes("projects")}
          onToggle={() => sections.fold("projects", !sections.folded.includes("projects"))}
          scroller={{ listRef, topInset: listTopInset, bottomInset: listPaddingBottom }}
          selectedThreadKey={selectedThreadKey}
          onOpenThread={selectThread}
        />
      )}
    </>
  );

  if (Platform.OS === "android" && threadListItems.length === 0 && !showsTitleAlone) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface="screen">
          <View className="flex-1">
            <View
              className="flex-1 items-center justify-center px-4"
              style={{ paddingBottom: insets.bottom }}
            >
              {listEmpty}
            </View>
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  return (
    <ThreadsPutAwayContext value={putAway}>
      <View className={containerClassName}>
        <ScreenContent surface="screen">
          <View
            ref={bindContainer}
            className={cn("flex-1", Platform.OS !== "android" && contentBackground)}
          >
            <SwipeableScrollGateProvider enabled={swipeEnabled} activation={swipeRowActivation}>
              <GestureDetector gesture={homeScrollGesture}>
                <AnimatedLegendList
                  itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                  ref={listRef}
                  onLayout={() => {
                    shelfAnchor.sync();
                    sectionPlaces.sync();
                  }}
                  onLoad={() => {
                    settleLaunchSplashHomeRows();
                    shelfAnchor.sync();
                    sectionPlaces.sync();
                    hasReturned.current = true;
                    returnToPlace();
                    // After the render that hides the splash, which settling the rows queued. A touch
                    // does not reach a gesture enabled after it began, so this cannot wait for one.
                    queueMicrotask(() => activateVisibleRows(homeListItems));
                  }}
                  onTouchStart={(event) => {
                    threadSearch.holdOrder?.();
                    trackListTouches(event, true);
                  }}
                  onTouchEnd={(event) => trackListTouches(event, false)}
                  onTouchCancel={(event) => trackListTouches(event, false)}
                  renderScrollComponent={Platform.OS === "ios" ? renderHomeScrollView : undefined}
                  data={homeListItems}
                  renderItem={renderItem}
                  keyExtractor={keyExtractor}
                  getItemType={(item) =>
                    item.type === "list-thread"
                      ? `list-thread:${item.item.variant}`
                      : item.type === "section-row"
                        ? `${item.section}:${item.row.type}`
                        : item.type
                  }
                  itemsAreEqual={homeItemsAreEqual}
                  estimatedItemSize={ESTIMATED_THREAD_LIST_ROW_HEIGHT}
                  drawDistance={drawDistance}
                  // The list reads a new distance at the next scroll or data change; do it now.
                  dataVersion={drawDistance}
                  maintainVisibleContentPosition={maintainVisibleContentPosition}
                  recycleItems
                  // Rows render again exactly when what they read changes: the compiler keeps
                  // renderItem's identity until then.
                  extraData={renderItem}
                  ListHeaderComponent={listHeader}
                  onMetricsChange={({ headerSize }) => scrollAnchor.setHeaderSize(headerSize)}
                  // Lifted above the rows, so that nothing opened or dragged in it is covered.
                  ListHeaderComponentStyle={{ zIndex: 1 }}
                  onEndReached={() => loadMoreOf(listsGroupChats ? "groupChats" : "threads")}
                  onEndReachedThreshold={0.5}
                  ListEmptyComponent={noThreads}
                  style={{ flex: 1 }}
                  automaticallyAdjustsScrollIndicatorInsets={Platform.OS === "ios"}
                  contentInsetAdjustmentBehavior="never"
                  contentInset={Platform.OS === "ios" ? { top: listTopInset } : undefined}
                  initialScrollIndex={remountScrollIndex}
                  initialScrollOffset={
                    remountScrollIndex === undefined && initialScrollOffset > 0
                      ? initialScrollOffset - listTopInset
                      : undefined
                  }
                  showsVerticalScrollIndicator={false}
                  keyboardDismissMode="on-drag"
                  keyboardShouldPersistTaps="handled"
                  {...scrollGateHandlers}
                  scrollEventThrottle={16}
                  contentContainerStyle={{
                    paddingLeft: listInsets.left,
                    paddingRight: listInsets.right,
                    paddingBottom: listPaddingBottom,
                  }}
                />
              </GestureDetector>
            </SwipeableScrollGateProvider>
            {places.below.length === 0 ? null : (
              <View
                testID="section-titles"
                className="absolute inset-x-0 bottom-0 bg-drawer"
                style={{
                  height: places.below.length * SECTION_TITLE_HEIGHT + listPaddingBottom,
                  paddingLeft: listInsets.left,
                  paddingRight: listInsets.right,
                }}
              >
                {places.below.map((section) => (
                  <LowerSectionTitle
                    key={section}
                    section={section}
                    isInList={false}
                    onToggle={toggleSection}
                  />
                ))}
              </View>
            )}
            {sidebarFooter}
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    </ThreadsPutAwayContext>
  );
}
