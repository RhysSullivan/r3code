import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useLayoutEffect } from "react";
import { Platform } from "nitro-ui-core";
import {
  createBottomTabNavigator,
  createStackNavigator,
  NavigationContainer,
  type SharedTabs,
} from "nitro-ui-navigation";

import pullRequestIcon from "./assets/pull-request.png";
import barChartFillIcon from "./ui/icons/pierre/bar-chart-fill.svg";
import barChartIcon from "./ui/icons/pierre/bar-chart.svg";
import commentFillIcon from "./ui/icons/pierre/comment-fill.svg";
import commentIcon from "./ui/icons/pierre/comment.svg";
import gearFillIcon from "./ui/icons/pierre/gear-fill.svg";
import gearIcon from "./ui/icons/pierre/gear.svg";
import pierrePullRequestFillIcon from "./ui/icons/pierre/pull-request-fill.svg";
import pierrePullRequestIcon from "./ui/icons/pierre/pull-request.svg";
import squircleDotFillIcon from "./ui/icons/pierre/squircle-dot-fill.svg";
import squircleDotIcon from "./ui/icons/pierre/squircle-dot.svg";
import { installStoreUpdateChecks } from "./features/appStore/storeUpdate.ts";
import { installPermissionUpdateNotice } from "./features/connection/permissionUpdateNotice.ts";
import { ConnectDeviceApprovalCoordinator } from "./features/connection/ConnectDeviceApprovalCoordinator.tsx";
import { WelcomeCoordinator } from "./features/connection/WelcomeCoordinator.tsx";
import { HomePageMarks, useNavigationTabMarks } from "./features/home/HomePageMarks.tsx";
import { HomeRouteScreen } from "./features/home/HomeRouteScreen.tsx";
import { openHomePageAtom } from "./features/home/openHomePage.ts";
import { IssuesScreen } from "./features/issues/IssuesScreen.tsx";
import { HardwareKeyboardCommandProvider } from "./features/keyboard/HardwareKeyboardCommandProvider.tsx";
import { ForgeListScreen } from "./features/forge/forgeList.tsx";
import { installDirectPush } from "./features/notifications/directPush.ts";
import { installNotificationResponses } from "./features/notifications/notificationResponses.ts";
import { installUserTouches } from "./features/notifications/userPresence.ts";
import { SettingsTab } from "./features/settings/SettingsTab.tsx";
import { installIncomingShareRuntime } from "./features/sharing/incomingShareRuntime.ts";
import { installAgentThreadRowLayout } from "./features/home/agentThreadRowLayout.ts";
import { installAppShortcuts } from "./features/shortcuts/appShortcutsRuntime.ts";
import { installAppIntents } from "./features/intents/intentsRuntime.ts";
import { GlobalVoiceInputControl } from "./features/voice/GlobalVoiceInputControl.tsx";
import { installAppUpdateChecks } from "./features/updates/appUpdates.ts";
import { firstScreenLayout } from "./features/updates/firstScreen.tsx";
import { restoreReloadPage } from "./features/updates/reloadPage.ts";
import { reportStart } from "./features/updates/startReport.ts";
import { UsageAccountScreen } from "./features/usage/UsageAccountScreen.tsx";
import { UsageScreen } from "./features/usage/UsageScreen.tsx";
import { WrappedScreen } from "./features/wrapped/WrappedScreen.tsx";
import { WidgetSyncCoordinator } from "./widgets/WidgetSyncCoordinator.tsx";
import { useMessages } from "./i18n/messages.ts";
import { createSheetSplitNavigator } from "./navigation/createSheetSplitNavigator.tsx";
import { detailScreens } from "./navigation/detailScreens.tsx";
import {
  isHomePage,
  launchNavigationTab,
  NAVIGATION_TAB_LABELS,
  NAVIGATION_TAB_SYMBOLS,
  type NavigationTab,
  visibleNavigationTabs,
} from "./navigation/navigationTabs.ts";
import { routePresentation } from "./navigation/routePresentations.ts";
import {
  attachRootNavigation,
  flushRootNavigation,
  installAppLinks,
  openAppLink,
  openNewChatWithDraft,
  recordRootNavigationState,
  showHomePage,
  syncComposeTabVisibility,
} from "./navigation/rootNavigation.ts";
import { SplitEmptyDetail } from "./navigation/SplitEmptyDetail.tsx";
import { lastOpenChat } from "./navigation/lastOpenChat.ts";
import { getTabSplitController, subscribeTabSplitLayout } from "./navigation/splitView.ts";
import type { RootRoutes, TabRoutes, TabStackRoutes, UsageRoutes } from "./routes.ts";
import { beginNewChat, restoreUnsentNewChats } from "./state/newChat.ts";
import { preferencesAtom, readPreferences, savePreferences } from "./state/preferences.ts";
import { readIOSChromePosture } from "./ui/chromePosture.ts";
import { installIdleThreadPages } from "./state/threads.ts";
import { appAtomRegistry } from "./state/registry.ts";
import { workspaceConnections } from "./state/threadList.ts";
import { installMovedThreadDrafts } from "./state/threadRun.ts";
import { onAppStateChange } from "./platform/deviceSignals.ts";
import { startAttachmentUploads } from "./state/composerAttachments.ts";
import { flushComposerDrafts } from "./state/composerDrafts.ts";
import { useAppearanceTypography } from "./ui/fonts.ts";
import { buildAndroidChromeConfigJson, useTheme } from "./ui/theme.ts";
import { installComposeTab, setAlertButtonTitles, setAndroidNavigationStyle } from "./ui/uikit.ts";

const Tabs = createBottomTabNavigator<TabRoutes>();
const RootStack = createStackNavigator<RootRoutes>();
const UsageStack = createStackNavigator<UsageRoutes>();
// Tab roots sit in native split navigators (collapsing to a single stack on phones and expanding
// to sidebar + detail columns on iPad, iPhone Duo, foldables, and tablets).
const TabStack = createSheetSplitNavigator<TabStackRoutes>();

/** Selector-scoped visible tab list so unrelated preference changes never re-render TabsScreen. */
const visibleTabsKeyAtom = Atom.map(preferencesAtom, (prefs) =>
  visibleNavigationTabs(prefs.navigationTabOrder, prefs.hiddenNavigationTabs).join(","),
).pipe(Atom.keepAlive);

/** Beside the open chat, the sidebar stays as the user left it, also after a restart. */
function rememberSidebar(displayMode: "detailOnly" | "sidebarBesideDetail" | "sidebarOverDetail") {
  // Held upright it only floats in. The inspector hides it to make room, and brings it back.
  if (readIOSChromePosture() === "duo-unfolded-portrait") return;
  const isHidden = displayMode === "detailOnly";
  if (isHidden && getTabSplitController("Chats")?.isInspectorVisible() === true) return;
  if (readPreferences().sidebarHidden !== isHidden)
    void savePreferences({ sidebarHidden: isHidden });
}

function ChatsTab() {
  const m = useMessages();
  const isSidebarHidden = useAtomValue(preferencesAtom, (preferences) => preferences.sidebarHidden);
  return (
    <TabStack.Navigator
      tabName="Chats"
      displayMode={isSidebarHidden ? "detailOnly" : "sidebarBesideDetail"}
      onDisplayModeChange={rememberSidebar}
      initialRouteName="Chats"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="chats" />}
      drawer={<HomeRouteScreen />}
    >
      <TabStack.Screen
        name="Chats"
        component={HomeRouteScreen}
        options={{ title: m(msg("Home")) }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function PullRequestsTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="PullRequests"
      initialRouteName="PullRequestList"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="forge" />}
    >
      <TabStack.Screen
        name="PullRequestList"
        component={ForgeListScreen}
        options={{ title: m(msg("Pull requests")) }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function IssuesTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="IssuesTab"
      initialRouteName="IssueList"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="issues" />}
    >
      <TabStack.Screen
        name="IssueList"
        component={IssuesScreen}
        options={{ title: m(msg({ context: "screen title, list of issues" })`Issues`) }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function UsageTab() {
  const m = useMessages();
  return (
    <UsageStack.Navigator initialRouteName="Usage" screenLayout={firstScreenLayout}>
      <UsageStack.Screen
        name="Usage"
        component={UsageScreen}
        options={{ title: m(msg({ context: "navigation tab, provider usage limits" })`Usage`) }}
      />
      <UsageStack.Screen
        name="UsageAccount"
        component={UsageAccountScreen}
        options={{ title: m(msg({ context: "screen title" })`Account`) }}
      />
      <UsageStack.Screen
        name="Wrapped"
        component={WrappedScreen}
        options={{ title: m(msg("Wrapped 2026")) }}
      />
    </UsageStack.Navigator>
  );
}

const ROUTE_FOR_TAB: Readonly<Record<NavigationTab, keyof TabRoutes>> = {
  // One screen with all four, which share the open chat beside them.
  projects: "Chats",
  notifications: "Chats",
  threads: "Chats",
  groupChats: "Chats",
  pullRequests: "PullRequests",
  issues: "IssuesTab",
  usage: "UsageTab",
};

export function App() {
  // Restore unsent threads once navigation mounts.
  useEffect(() => {
    restoreReloadPage();
    installAppLinks();
    const stopResponses = installNotificationResponses(openAppLink);
    const stopTouches = installUserTouches();
    const stopDirectPush = installDirectPush();
    void restoreUnsentNewChats();
    startAttachmentUploads();
    // iOS can suspend the app before a debounced draft save runs.
    const stopDraftFlush = onAppStateChange((state) => {
      if (state === "active") void restoreUnsentNewChats();
      else {
        void flushComposerDrafts();
        lastOpenChat.save();
      }
    });
    const stopShortcuts = installAppShortcuts();
    const stopIntents = installAppIntents();
    const stopShares = installIncomingShareRuntime();
    const stopSplitSync = subscribeTabSplitLayout(syncComposeTabVisibility);
    const stopAgentRowLayout = installAgentThreadRowLayout();
    const stopMovedThreadDrafts = installMovedThreadDrafts();
    const stopIdleThreadPages = installIdleThreadPages();
    const stopStoreUpdateChecks = installStoreUpdateChecks();
    const stopPermissionNotice = installPermissionUpdateNotice();
    const stopAppUpdateChecks = installAppUpdateChecks();
    reportStart();
    return () => {
      stopResponses();
      stopTouches();
      stopDirectPush();
      stopMovedThreadDrafts();
      stopPermissionNotice();
      stopIdleThreadPages();
      stopStoreUpdateChecks();
      stopAppUpdateChecks();
      stopDraftFlush();
      stopAgentRowLayout();
      stopShortcuts();
      stopIntents();
      stopShares();
      stopSplitSync();
    };
  }, []);

  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ConnectDeviceApprovalCoordinator />
      <WidgetSyncCoordinator />
      <NavigationContainer
        ref={attachRootNavigation}
        onReady={flushRootNavigation}
        // Compact stacks hide the tab bar over pushed screens; expanded split views keep it beside
        // the sidebar (hiding on iOS only when the user collapses the sidebar into detail-only).
        onStateChange={() => {
          syncComposeTabVisibility();
          recordRootNavigationState();
        }}
      >
        <RootStack.Navigator initialRouteName="Tabs">
          <RootStack.Screen name="Tabs" component={TabsScreen} options={{ headerShown: false }} />
        </RootStack.Navigator>
      </NavigationContainer>
      <WelcomeCoordinator />
      <GlobalVoiceInputControl />
      <HardwareKeyboardCommandProvider />
    </RegistryContext.Provider>
  );
}

function NativeChromeSync() {
  const theme = useTheme();
  const { uiFonts } = useAppearanceTypography();
  const hasConnections = useAtomValue(
    workspaceConnections.environmentsAtom,
    (envs) => envs.length > 0,
  );
  useEffect(() => {
    try {
      setAndroidNavigationStyle(
        buildAndroidChromeConfigJson({
          theme,
          hasConnections,
          uiFont: uiFonts.regular,
          uiFontMedium: uiFonts.medium,
        }),
      );
    } catch {
      // Non-fatal on stub runtimes.
    }
  }, [theme, hasConnections, uiFonts]);
  return null;
}

function TabsScreen() {
  const m = useMessages();
  const visibleTabsKey = useAtomValue(visibleTabsKeyAtom);
  const visibleTabs = (
    visibleTabsKey ? visibleTabsKey.split(",") : []
  ) as ReadonlyArray<NavigationTab>;
  const launchTab = launchNavigationTab(visibleTabs, readPreferences().navigationTab);
  const initialRouteName = launchTab === null ? "SettingsTab" : ROUTE_FOR_TAB[launchTab];

  const composeTitle = m(msg("New chat"));
  const cancelTitle = m(msg("Cancel"));
  const okTitle = m(msg("OK"));

  // The compose button floats beside the native tab bar (T3UIKit), like apps/mobile's. Installing
  // it decides whether the system tab bar shows, which has to be settled before UIKit first lays
  // the tabs out: decided later, the iPhone Duo's rail comes up without its tabs. A layout effect
  // is queued before that first pass; a passive effect lands on either side of it.
  useLayoutEffect(() => {
    const activeTabs = (
      visibleTabsKey ? visibleTabsKey.split(",") : []
    ) as ReadonlyArray<NavigationTab>;
    // The filled symbol of each tab, in their order, for the one that is open.
    const selectedSymbols = activeTabs.map((tab) => NAVIGATION_TAB_SYMBOLS[tab].selected);
    installComposeTab(composeTitle, "square.and.pencil", selectedSymbols, () => {
      beginNewChat();
      openNewChatWithDraft();
    });
  }, [composeTitle, visibleTabsKey]);

  useEffect(() => setAlertButtonTitles(cancelTitle, okTitle), [cancelTitle, okTitle]);

  const homeTabs = useHomeTabs(visibleTabs);

  return (
    <>
      <HomePageMarks />
      {Platform.OS === "android" ? <NativeChromeSync /> : null}
      <Tabs.Navigator initialRouteName={initialRouteName}>
        {visibleTabs.some(isHomePage) ? (
          <Tabs.Screen
            key="Chats"
            name="Chats"
            component={ChatsTab}
            options={{
              title: m(NAVIGATION_TAB_LABELS.threads),
              tabBarPosition: visibleTabs.findIndex(isHomePage),
              ...Platform.select({
                ios: { sharedTabs: homeTabs },
                android: { tabBarIcon: commentIcon, tabBarSelectedIcon: commentFillIcon },
              }),
            }}
          />
        ) : null}
        {visibleTabs.map((tab, tabBarPosition) => {
          switch (tab) {
            case "pullRequests":
              return (
                <Tabs.Screen
                  key="PullRequests"
                  name="PullRequests"
                  component={PullRequestsTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.pullRequests),
                    tabBarPosition,
                    tabBarIcon: Platform.select({
                      ios: pullRequestIcon,
                      android: pierrePullRequestIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: pierrePullRequestFillIcon,
                    }),
                  }}
                />
              );
            case "issues":
              return (
                <Tabs.Screen
                  key="IssuesTab"
                  name="IssuesTab"
                  component={IssuesTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.issues),
                    tabBarPosition,
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "smallcircle.filled.circle" },
                      android: squircleDotIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: squircleDotFillIcon,
                    }),
                  }}
                />
              );
            case "usage":
              return (
                <Tabs.Screen
                  key="UsageTab"
                  name="UsageTab"
                  component={UsageTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.usage),
                    tabBarPosition,
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "chart.bar.xaxis" },
                      android: barChartIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: barChartFillIcon,
                    }),
                  }}
                />
              );
            default:
              return null;
          }
        })}
        <Tabs.Screen
          key="SettingsTab"
          name="SettingsTab"
          component={SettingsTab}
          options={{
            title: m(msg("Settings")),
            tabBarPosition: visibleTabs.length,
            tabBarIcon: Platform.select({
              ios: { sfSymbol: "gearshape" },
              android: gearIcon,
            }),
            tabBarSelectedIcon: Platform.select({
              ios: undefined,
              android: gearFillIcon,
            }),
          }}
        />
      </Tabs.Navigator>
    </>
  );
}

/** The tabs of Home's pages: one screen has them all, so that they share the chat beside them. */
function useHomeTabs(visibleTabs: ReadonlyArray<NavigationTab>): SharedTabs {
  const m = useMessages();
  const isMarked = useNavigationTabMarks();
  return {
    tabs: visibleTabs.flatMap((tab, position) =>
      isHomePage(tab)
        ? [
            {
              key: tab,
              title: m(NAVIGATION_TAB_LABELS[tab]),
              icon: { sfSymbol: NAVIGATION_TAB_SYMBOLS[tab].icon },
              position,
              // A space makes a dot without a number.
              ...(isMarked(tab) ? { badge: " " } : {}),
            },
          ]
        : [],
    ),
    selected: useAtomValue(openHomePageAtom),
    onSelect: (key) => {
      if (isHomePage(key)) showHomePage(key);
    },
  };
}
