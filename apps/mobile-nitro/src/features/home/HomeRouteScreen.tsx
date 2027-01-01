import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ActivityItem } from "@t3tools/client-runtime/activity";
import { readHomePlace } from "@t3tools/client-runtime/home-place";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View, type ViewRef } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { RestWhileHidden } from "../../lib/RestWhileHidden.tsx";
import { useIsFocused } from "../../lib/screenState.ts";
import { type HomePage, isHomePage } from "../../navigation/navigationTabs.ts";
import {
  openAppLink,
  threadRouteParams,
  useSelectedSplitDetail,
} from "../../navigation/rootNavigation.ts";
import {
  selectSplitDetail,
  SidebarDrawerContext,
  useCloseFloatingSidebar,
  useIsSplitExpanded,
  useSplitRole,
} from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { workspaceStateAtom } from "../../state/threadList.ts";
import { useSidebarRowThreadKey } from "../../state/threads.ts";
import { NavigationBar, useSearchField } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reviewPrompt } from "../appStore/reviewPrompt.ts";
import { startWithConversation } from "../topicProjects/projectList.ts";
import { showProjectChatEnd } from "../topicProjects/showProjectChatEnd.ts";
import {
  HiddenInboxObserver,
  HomeScreen,
  HomeStartupTrace,
  useConnectionStatus,
} from "./HomeScreen.tsx";
import { HomePageScreen } from "./HomePageScreen.tsx";
import { HomeSidebar } from "./HomeSidebar.tsx";
import { openHomePage, openHomePageAtom } from "./openHomePage.ts";
import { rememberThreadSearch, setActiveThreadSearch } from "./threadSearchHistory.ts";
import { ThreadSearchRecents } from "./ThreadSearchRecents.tsx";

/** The chat beside a page of Home, and how the page opens one. */
export interface HomeChats {
  /** The list row of the open thread, or null beside none. */
  readonly selectedThreadKey: string | null;
  /** The chat beside the list, if there is room for one. */
  readonly openChatKey: string | null;
  /** Opens a chat where it was left, or a project's at its end. */
  readonly onOpenThread: (chat: ScopedThreadRef) => void;
  /** Opens a chat whose place in it is decided already. */
  readonly onOpenChat: (chat: ScopedThreadRef) => void;
  readonly onOpenRun: (run: NonNullable<ActivityItem["run"]>) => void;
}

const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

/** One page of Home. It stays as it was while another one, or results, show in its place. */
function HomeLayer(props: { readonly isShown: boolean; readonly children: ReactNode }) {
  const view = useRef<ViewRef>(null);
  // Hidden in the layout it would lose its size, and its list the place in it.
  useLayoutEffect(() => view.current?.setHidden(!props.isShown), [props.isShown]);
  return (
    <View ref={view} layout={FILL}>
      <RestWhileHidden isHidden={!props.isShown}>{props.children}</RestWhileHidden>
    </View>
  );
}

/**
 * The pages of Home, or all of them in the sidebar where there is room for the open chat beside it.
 * A search takes its place with results, and leaves it where it was.
 */
export function HomeRouteScreen() {
  const m = useMessages();
  const theme = useTheme();
  const route = useRoute();
  const ownPage = (route.params as { readonly page?: unknown } | undefined)?.page;
  // One that opened from Settings shows its page alone.
  const isTab = !isHomePage(ownPage);
  const openPage = useAtomValue(openHomePageAtom);
  const page = isHomePage(ownPage) ? ownPage : openPage;
  const isOnScreen = useIsFocused();
  const isInDrawer = useContext(SidebarDrawerContext) !== null;
  const splitRole = useSplitRole();
  const isSplit = useIsSplitExpanded();
  const isSidebar = isTab && isSplit && splitRole === "sidebar";
  const hasNoConnections = useAtomValue(
    workspaceStateAtom,
    (state) => !state.hasConnections && !state.isLoadingConnections,
  );

  const [query, setQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchField = useSearchField();
  const searchHistory = useAtomValue(
    preferencesAtom,
    (preferences) => preferences.threadSearchHistory,
  );
  const isSearching = query.trim() !== "";

  // Split views keep the thread open beside the list, so nothing marks the end of reading it.
  const isListAlone = isOnScreen && !isSplit;
  // Asks the store for its rating sheet when a finished thread closes; drops the ask if covered.
  useEffect(() => (isListAlone ? reviewPrompt.threadListShown() : undefined), [isListAlone]);

  // Folding the phone shows the page with what the user was at in the sidebar.
  const wasSidebar = useRef(isSidebar);
  useLayoutEffect(() => {
    if (wasSidebar.current && !isSidebar && isOnScreen) openHomePage(readHomePlace().page);
    wasSidebar.current = isSidebar;
  }, [isSidebar, isOnScreen]);

  const chats = useHomeChats();
  // Every page says how to begin while there is nothing to show at all.
  const shown: HomePage = hasNoConnections ? "threads" : page;
  const [visited, setVisited] = useState<ReadonlyArray<HomePage>>([shown]);
  if (!visited.includes(shown)) setVisited([...visited, shown]);
  const pages = isTab ? visited : [shown];
  const showsThreads = isOnScreen && (isSidebar || isSearching || shown === "threads");

  const connectionStatus = useConnectionStatus();
  return (
    <View layout={{ flex: 1 }} style={{ background: isSidebar ? theme.drawer : theme.screen }}>
      {/* A closed drawer knows only old rows. The sidebar of iOS observes the inbox all along. */}
      {showsThreads || isInDrawer ? null : <HiddenInboxObserver searching={isSearching} />}
      <NavigationBar
        title={{
          text: "T3 Code",
          brand: true,
          ...(connectionStatus === null
            ? {}
            : {
                status: {
                  label: connectionStatus.label,
                  progress: connectionStatus.showsProgress,
                  syncing: connectionStatus.syncing,
                  onPress: () =>
                    openAppLink({ kind: "settings", screen: { name: "Environments" } }),
                },
              }),
        }}
        search={{
          placeholder: m(msg({ context: "search field placeholder" })`Search`),
          onChange: (text) => {
            // Cancel and the clear button empty the field in one step.
            if (text.trim() === "" && query.trim().length > 1) rememberThreadSearch(query);
            setActiveThreadSearch(text);
            setQuery(text);
          },
          onActiveChange: setIsSearchOpen,
          field: searchField,
        }}
        railCompose={!isSidebar}
      />
      <View layout={{ flex: 1 }}>
        {isSidebar ? (
          <HomeLayer isShown={!isSearching}>
            <HomeSidebar {...chats} isVisible={isOnScreen && !isSearching} />
          </HomeLayer>
        ) : (
          pages.map((each) => {
            const isShown = each === shown && !isSearching;
            return (
              <HomeLayer key={each} isShown={isShown}>
                {each === "threads" ? (
                  <HomeScreen query="" visible={isOnScreen && isShown} />
                ) : (
                  <HomePageScreen
                    {...chats}
                    page={each}
                    isSidebar={isSplit && splitRole === "sidebar"}
                    isVisible={isOnScreen && isShown}
                  />
                )}
              </HomeLayer>
            );
          })
        )}
        {isSearching ? (
          <View layout={FILL}>
            <HomeScreen query={query} visible={isOnScreen} />
          </View>
        ) : null}
        {isSearchOpen && query === "" && searchHistory.length > 0 ? (
          <View layout={FILL} style={{ background: isSidebar ? theme.drawer : theme.screen }}>
            <ThreadSearchRecents
              searches={searchHistory}
              sidebarPane={isSidebar}
              onSelect={searchField.setText}
              onClear={() => void savePreferences({ threadSearchHistory: [] })}
            />
          </View>
        ) : null}
      </View>
      <HomeStartupTrace visible={isOnScreen} />
    </View>
  );
}

function useHomeChats(): HomeChats {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const closeFloatingSidebar = useCloseFloatingSidebar();
  const detail = useSelectedSplitDetail("Chats");
  const { environmentId, threadId } = detail?.params ?? {};
  const openChatKey =
    splitRole === "sidebar" &&
    detail?.name === "Thread" &&
    typeof environmentId === "string" &&
    typeof threadId === "string"
      ? `${environmentId}:${threadId}`
      : null;
  const selectedThreadKey = useSidebarRowThreadKey(openChatKey);
  const onOpenChat = (chat: ScopedThreadRef) => {
    startWithConversation();
    selectSplitDetail<DetailRoutes, "Thread">(
      navigation,
      splitRole,
      "Thread",
      threadRouteParams(chat),
    );
    closeFloatingSidebar();
  };
  return {
    selectedThreadKey,
    openChatKey,
    onOpenChat,
    onOpenThread: (chat) => {
      showProjectChatEnd(scopedThreadKey(chat));
      onOpenChat(chat);
    },
    onOpenRun: ({ environmentId, id }) =>
      selectSplitDetail<DetailRoutes, "WorkflowRun">(navigation, splitRole, "WorkflowRun", {
        environmentId,
        runId: id,
        title: "",
      }),
  };
}
