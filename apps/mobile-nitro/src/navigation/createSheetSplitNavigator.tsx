import {
  Activity,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform } from "nitro-ui-core";
import {
  createNavigatorFactory,
  type DefaultNavigatorOptions,
  NativeSplitHost,
  NativeStackHost,
  NavigationProvider,
  NavigationSplit,
  NavigationStack,
  type ParamListBase,
  shownDisplayMode,
  type SplitActionHelpers,
  type SplitBehavior,
  type SplitDisplayMode,
  type SplitNavigationOptions,
  type SplitNavigationProp,
  SplitRouter,
  SplitViewContext,
  StackActions,
  type StackActionHelpers,
  type StackNavigationState,
  type StackRouterOptions,
  StackScreen,
  type TypedNavigator,
  useNavigationBuilder,
  useSplitLayout,
} from "nitro-ui-navigation";
import { useRootContext, View } from "nitro-ui-renderer";

import { firstScreenLayout } from "../features/updates/firstScreen.tsx";
import type { TabRoutes } from "../routes.ts";
import { useIOSChromePosture } from "../ui/chromePosture.ts";
import {
  createSidebarDrag,
  SidebarDragContext,
  SidebarDrawer,
  SidebarMeasure,
} from "./SidebarDrawer.tsx";
import {
  GroupStack,
  isPresentedOptions,
  type Presentation,
  PresentedGroup,
  useViewControllerSize,
} from "./createSheetStackNavigator.tsx";
import {
  autoRevealInspectorVisibility,
  clearTabSplitLayout,
  closeInspectorVisibility,
  EMPTY_INSPECTOR_VISIBILITY_STATE,
  EMPTY_MOUNTED_INSPECTOR_STATE,
  INSPECTOR_MIN_DETAIL_WIDTH,
  inspectorColumnWidth,
  InspectorColumnSupportedContext,
  InspectorPaneContext,
  type InspectorVisibilityState,
  ListColumnSupportedContext,
  type MountedInspectorState,
  openInspectorVisibility,
  reconcileInspectorVisibility,
  reconcileMountedInspectorPanes,
  registerTabSplitController,
  reportTabSplitLayout,
  shouldAutoRevealInspector,
  showsInspectorColumn,
  type SplitInspectorConfig,
  type SplitInspectorRegistry,
  SplitInspectorRegistryContext,
  SplitRoleContext,
  supportsInspectorColumn,
  type TabSplitController,
  unregisterTabSplitController,
} from "./splitView.ts";

export interface SheetSplitNavigationOptions extends SplitNavigationOptions {
  readonly presentation?: Presentation;
  /** A sheet's heights as fractions of the largest, smallest first; 1 is full height. */
  readonly sheetDetents?: readonly number[];
  /** On Android, the sheet is only as tall as its page when that is shorter. */
  readonly sheetFitsContent?: boolean;
  readonly sharedElementId?: string;
}

type NavigatorProps = DefaultNavigatorOptions<
  ParamListBase,
  undefined,
  StackNavigationState<ParamListBase>,
  SheetSplitNavigationOptions,
  {},
  SplitNavigationProp<ParamListBase>
> &
  StackRouterOptions & {
    readonly tabName?: keyof TabRoutes;
    readonly collapsed?: boolean;
    readonly displayMode?: SplitDisplayMode;
    readonly onDisplayModeChange?: (displayMode: Exclude<SplitDisplayMode, "automatic">) => void;
    readonly splitBehavior?: SplitBehavior;
    readonly showsSidebarToggle?: boolean;
    readonly sidebarWidth?: number;
    readonly minimumSidebarWidth?: number;
    readonly maximumSidebarWidth?: number;
    readonly inspectorWidth?: number;
    readonly minimumDetailWidth?: number;
    readonly placeholder?: ReactNode;
    /** What the sidebar shows, once more for the one that a finger pulls in over a chat. */
    readonly drawer?: ReactNode;
  };

type Builder = ReturnType<
  typeof useNavigationBuilder<
    StackNavigationState<ParamListBase>,
    StackRouterOptions,
    StackActionHelpers<ParamListBase> & SplitActionHelpers<ParamListBase>,
    SheetSplitNavigationOptions,
    {}
  >
>;
type Route = Builder["state"]["routes"][number];

function isInspector(node: ReactNode) {
  return node !== undefined && node !== null && typeof node !== "boolean" && node !== "";
}

function inspectorConfigSignature(config: SplitInspectorConfig): string {
  const activePane = config.panes.find((pane) => pane.key === config.active);
  return [
    config.active,
    config.revealKey ?? "",
    activePane?.title ?? "",
    activePane?.headerShown === false ? "0" : "1",
    config.panes.map((pane) => pane.key).join(","),
    config.revision ?? "",
    config.readsNarrow === true ? "1" : "0",
    config.isKeptOpen === true ? "1" : "0",
  ].join("\u001F");
}

/** External store so route inspector updates never read/write refs during render or re-render on streaming ticks. */
function createInspectorStore() {
  let configs = new Map<string, SplitInspectorConfig>();
  const signatures = new Map<string, string>();
  const listeners = new Set<() => void>();
  const notify = () => {
    configs = new Map(configs);
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: (): ReadonlyMap<string, SplitInspectorConfig> => configs,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    sync(routeKey: string, config: SplitInspectorConfig | null): boolean {
      if (config === null) return this.unregister(routeKey);
      const nextSig = inspectorConfigSignature(config);
      const prevSig = signatures.get(routeKey);
      configs.set(routeKey, config);
      if (nextSig !== prevSig) {
        signatures.set(routeKey, nextSig);
        notify();
        return true;
      }
      return false;
    },
    unregister(routeKey: string): boolean {
      if (!configs.has(routeKey)) return false;
      configs.delete(routeKey);
      signatures.delete(routeKey);
      notify();
      return true;
    },
  };
}

/**
 * Native split navigator with presented sheet/modal groups and a multi-pane native Inspector column.
 * Base routes live in `NativeSplitHost` (sidebar + detail + inspector); presented routes open over it.
 */
function SheetSplitNavigator({
  tabName,
  collapsed = false,
  displayMode = "sidebarBesideDetail",
  onDisplayModeChange,
  splitBehavior = "tile",
  showsSidebarToggle = true,
  sidebarWidth = 336,
  minimumSidebarWidth = 300,
  maximumSidebarWidth = 380,
  inspectorWidth,
  minimumDetailWidth = INSPECTOR_MIN_DETAIL_WIDTH,
  placeholder,
  drawer,
  ...props
}: NavigatorProps) {
  const { state, navigation, describe, descriptors, render } = useNavigationBuilder<
    StackNavigationState<ParamListBase>,
    StackRouterOptions,
    StackActionHelpers<ParamListBase> & SplitActionHelpers<ParamListBase>,
    SheetSplitNavigationOptions,
    {}
  >(SplitRouter, { screenLayout: firstScreenLayout, ...props });
  const parent = useRootContext();
  const parentSize = useViewControllerSize(parent);
  const posture = useIOSChromePosture();
  const [split] = useState(() => new NavigationSplit());
  const [inspectorStore] = useState(createInspectorStore);
  const splitLayout = useSplitLayout(split, collapsed);
  const wideColumnSupported = supportsInspectorColumn({
    isCollapsed: splitLayout.isCollapsed,
    containerWidth: parentSize.width,
    fallback:
      Platform.OS === "ios"
        ? posture === "pad" || posture === "duo-unfolded-landscape"
        : !splitLayout.isCollapsed,
  });
  const listColumnSupported = supportsInspectorColumn({
    isCollapsed: splitLayout.isCollapsed,
    containerWidth: parentSize.width,
    fallback: true,
    readsNarrow: true,
  });
  const inspectorColumn =
    inspectorWidth ?? (parentSize.width > 0 ? inspectorColumnWidth(parentSize.width) : 380);
  const routeInspectors = useSyncExternalStore(
    inspectorStore.subscribe,
    inspectorStore.getSnapshot,
    inspectorStore.getSnapshot,
  );
  const [inspectorVisibility, setInspectorVisibility] = useState<InspectorVisibilityState>(
    EMPTY_INSPECTOR_VISIBILITY_STATE,
  );
  const [inspectorRequest, setInspectorRequest] = useState<
    { readonly key: string; readonly rootDetailKey: string | null } | undefined
  >(undefined);
  const [mountedInspector, setMountedInspector] = useState<MountedInspectorState>(
    EMPTY_MOUNTED_INSPECTOR_STATE,
  );
  const [popTargetKey, setPopTargetKey] = useState<string | null>(null);
  const [sidebarDrag] = useState(createSidebarDrag);

  const [revealedInspectors, setRevealedInspectors] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const latestRef = useRef({
    rootDetailKey: null as string | null,
    focusedKey: undefined as string | undefined,
    isCollapsed: false,
    displayMode: "sidebarBesideDetail" as Exclude<SplitDisplayMode, "automatic">,
    inspectorColumnSupported: false,
    inspectorSheetOpen: false,
    hasInspector: false,
    isInspectorVisible: false,
    hasRoomForBoth: false,
  });

  useLayoutEffect(() => {
    split.attachTo(parent);
    return () => {
      split.removeFromParent();
    };
  }, [split, parent]);

  useLayoutEffect(() => {
    const subscription = split.addOnPopListener((count) => {
      const popped = navigation.getState().routes.slice(-count);
      const action = StackActions.pop(count);
      navigation.dispatch({ ...action, target: state.key });
      const routes = navigation.getState().routes;
      const kept = popped.some((route) => routes.some((other) => other.key === route.key));
      if (kept) {
        split.restoreScreens();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [split, navigation, state.key]);

  // React hears of a back action only once UIKit has finished it. Reconciling against the routes it
  // leaves as it starts closes an inspector those routes opened together with the pop, and shows the
  // revealed route's panes while it slides back in. A popped route that auto-reveals its inspector
  // takes the inspector with it.
  useLayoutEffect(() => {
    const subscription = split.addOnPopStartListener((count) => {
      const routes = navigation.getState().routes;
      const remaining = routes.slice(0, -count);
      setPopTargetKey(remaining.at(-1)?.key ?? null);
      const configs = inspectorStore.getSnapshot();
      if (routes.slice(-count).some((route) => configs.get(route.key)?.revealKey !== undefined)) {
        // Set during the callback: UIKit only slides the column along with a back action that hasn't started yet.
        split.inspectorVisible = false;
        setInspectorVisibility(closeInspectorVisibility);
        return;
      }
      setInspectorVisibility((current) =>
        reconcileInspectorVisibility(current, {
          rootDetailKey: remaining[1]?.key ?? null,
          baseRouteKeys: new Set(remaining.map((route) => route.key)),
          inspectorColumnSupported: latestRef.current.inspectorColumnSupported,
        }),
      );
    });
    return () => {
      subscription.remove();
    };
  }, [split, navigation, inspectorStore]);

  useLayoutEffect(() => {
    if (onDisplayModeChange === undefined) return;
    const subscription = split.addOnDisplayModeChangedListener((mode) =>
      onDisplayModeChange(shownDisplayMode(mode)),
    );
    return () => {
      subscription.remove();
    };
  }, [split, onDisplayModeChange]);

  useLayoutEffect(() => {
    const subscription = split.addOnInspectorHiddenListener(() => {
      const { focusedKey, hasRoomForBoth } = latestRef.current;
      setInspectorRequest(undefined);
      setInspectorVisibility(closeInspectorVisibility);
      // Where there is no room for both, a sidebar that has just come took its place.
      if (split.displayMode !== "detailOnly" && !hasRoomForBoth) return;
      if (focusedKey !== undefined) inspectorStore.getSnapshot().get(focusedKey)?.onClose?.();
    });
    return () => {
      subscription.remove();
    };
  }, [split, inspectorStore]);

  const groups: Route[][] = [];
  for (const route of state.routes) {
    const options = descriptors[route.key]?.options ?? {};
    if (groups.length === 0 || isPresentedOptions(options)) groups.push([]);
    groups.at(-1)?.push(route);
  }
  const [base = [], ...presented] = groups;

  const rootDetailKey = base[1]?.key ?? null;
  const top = base.at(-1);
  if (
    popTargetKey !== null &&
    (top?.key === popTargetKey || !base.some((route) => route.key === popTargetKey))
  ) {
    setPopTargetKey(null);
  }
  const focused =
    popTargetKey === null ? top : (base.find((route) => route.key === popTargetKey) ?? top);
  const focusedKey = focused?.key;
  const focusedDescriptor = focusedKey === undefined ? undefined : descriptors[focusedKey];
  const baseRouteKeys = new Set(base.map((route) => route.key));
  const registeredInspector =
    focusedKey === undefined ? undefined : routeInspectors.get(focusedKey);
  // What is on screen decides how little room a column can do with.
  const inspectorColumnSupported =
    registeredInspector?.readsNarrow === true ? listColumnSupported : wideColumnSupported;

  // Selecting a different sidebar detail resets inspector visibility (matching apps/mobile's
  // handleSelectDetail), while pushing/popping within the same detail preserves the 3rd column.
  let effectiveVisibility = reconcileInspectorVisibility(inspectorVisibility, {
    rootDetailKey,
    baseRouteKeys,
    inspectorColumnSupported,
  });
  if (effectiveVisibility !== inspectorVisibility) {
    setInspectorVisibility(effectiveVisibility);
  }
  if (inspectorRequest !== undefined && inspectorRequest.rootDetailKey !== rootDetailKey) {
    setInspectorRequest(undefined);
  }

  const inspectorRegistry = useMemo<SplitInspectorRegistry>(
    () => ({
      sync(routeKey, config) {
        inspectorStore.sync(routeKey, config);
      },
      unregister(routeKey) {
        inspectorStore.unregister(routeKey);
      },
    }),
    [inspectorStore],
  );

  const optionInspector = focusedDescriptor?.options.inspector;
  const hasRegisteredInspector =
    registeredInspector !== undefined && registeredInspector.panes.length > 0;
  const hasOptionInspector = !hasRegisteredInspector && isInspector(optionInspector);
  const hasInspector = hasRegisteredInspector || hasOptionInspector;

  // Auto-reveal once per (routeKey, revealKey) when the 3rd column fits, pruning dropped routes.
  if (
    focusedKey !== undefined &&
    registeredInspector !== undefined &&
    shouldAutoRevealInspector({
      isCollapsed: !inspectorColumnSupported,
      routeKey: focusedKey,
      revealKey: registeredInspector.revealKey,
      revealedByRoute: revealedInspectors,
    })
  ) {
    const next = new Map(
      [...revealedInspectors].filter(([key]) => baseRouteKeys.has(key) || key === focusedKey),
    );
    next.set(focusedKey, registeredInspector.revealKey!);
    setRevealedInspectors(next);
    const revealed = autoRevealInspectorVisibility(effectiveVisibility, {
      rootDetailKey,
      routeKey: focusedKey,
    });
    if (revealed !== effectiveVisibility) {
      effectiveVisibility = revealed;
      setInspectorVisibility(revealed);
    }
  }

  const requestedConfig =
    inspectorRequest === undefined ? undefined : routeInspectors.get(inspectorRequest.key);
  const requestedDescriptor =
    inspectorRequest === undefined ? undefined : descriptors[inspectorRequest.key];
  const isRequestShown =
    inspectorRequest !== undefined &&
    inspectorRequest.key === focusedKey &&
    ((requestedConfig !== undefined && requestedConfig.panes.length > 0) ||
      (requestedDescriptor !== undefined && isInspector(requestedDescriptor.options.inspector)));
  const hasRoomForBoth =
    parentSize.width - sidebarWidth - inspectorColumn >= INSPECTOR_MIN_DETAIL_WIDTH;
  const isInspectorColumnVisible =
    inspectorColumnSupported &&
    hasInspector &&
    showsInspectorColumn({
      displayMode: splitLayout.displayMode,
      isAskedFor: effectiveVisibility.showsColumn || isRequestShown,
      isKeptOpen: hasRegisteredInspector && registeredInspector.isKeptOpen === true,
      hasRoomForBoth,
    });
  const inspectorSheetOpen =
    !inspectorColumnSupported &&
    focusedKey !== undefined &&
    (effectiveVisibility.sheetRouteKey === focusedKey || isRequestShown) &&
    hasInspector;
  const isInspectorVisible = isInspectorColumnVisible || inspectorSheetOpen;

  useLayoutEffect(() => {
    if (inspectorRequest === undefined) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setInspectorRequest((current) => (current === inspectorRequest ? undefined : current));
      const latestConfig = inspectorStore.getSnapshot().get(inspectorRequest.key);
      const latestOption = descriptors[inspectorRequest.key]?.options.inspector;
      if (
        (latestConfig !== undefined && latestConfig.panes.length > 0) ||
        isInspector(latestOption)
      ) {
        setInspectorVisibility((current) =>
          openInspectorVisibility(current, {
            rootDetailKey: inspectorRequest.rootDetailKey,
            focusedKey: inspectorRequest.key,
            inspectorColumnSupported: latestRef.current.inspectorColumnSupported,
          }),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [inspectorRequest, inspectorStore, descriptors]);

  useLayoutEffect(() => {
    latestRef.current = {
      rootDetailKey,
      focusedKey,
      isCollapsed: splitLayout.isCollapsed,
      displayMode: splitLayout.displayMode,
      inspectorColumnSupported,
      inspectorSheetOpen,
      hasInspector,
      isInspectorVisible,
      hasRoomForBoth,
    };
  }, [
    rootDetailKey,
    focusedKey,
    splitLayout.isCollapsed,
    splitLayout.displayMode,
    inspectorColumnSupported,
    inspectorSheetOpen,
    hasInspector,
    isInspectorVisible,
    hasRoomForBoth,
  ]);

  // Reconcile which inspector panes stay mounted for the focused route to preserve state & scroll.
  const availablePaneKeys = hasRegisteredInspector
    ? registeredInspector.panes.map((pane) => pane.key)
    : [];
  const nextMountedInspector = reconcileMountedInspectorPanes(mountedInspector, {
    routeKey: focusedKey ?? null,
    activeKey: hasRegisteredInspector ? registeredInspector.active : null,
    visible: isInspectorVisible,
    availableKeys: availablePaneKeys,
  });
  if (nextMountedInspector !== mountedInspector) {
    setMountedInspector(nextMountedInspector);
  }

  // Android's empty detail has no button for a hidden sidebar, and the tab bar hides with it.
  const sidebarStranded =
    Platform.OS === "android" &&
    rootDetailKey === null &&
    !splitLayout.isCollapsed &&
    splitLayout.displayMode === "detailOnly";
  useLayoutEffect(() => {
    if (sidebarStranded) split.showSidebar();
  }, [split, sidebarStranded]);

  // One that a finger pulled in counts as the sidebar, which iOS doesn't know of.
  const showSidebar = useCallback(() => {
    if (!sidebarDrag.isOpen()) split.showSidebar();
  }, [split, sidebarDrag]);
  const hideSidebar = useCallback(() => {
    sidebarDrag.close();
    split.hideSidebar();
  }, [split, sidebarDrag]);
  const showInspector = useCallback(() => {
    const key = latestRef.current.focusedKey;
    if (key !== undefined) {
      setInspectorRequest({ key, rootDetailKey: latestRef.current.rootDetailKey });
    }
  }, []);
  const hideInspector = useCallback(() => {
    const key = latestRef.current.focusedKey;
    setInspectorRequest(undefined);
    setInspectorVisibility(closeInspectorVisibility);
    if (key !== undefined) inspectorStore.getSnapshot().get(key)?.onClose?.();
  }, [inspectorStore]);
  const closeAndRun = useCallback(
    (then: () => void) => {
      if (!latestRef.current.inspectorSheetOpen) {
        then();
        return;
      }
      hideInspector();
      setTimeout(then, 0);
    },
    [hideInspector],
  );
  const toggleInspector = useCallback(() => {
    if (latestRef.current.isInspectorVisible) {
      hideInspector();
    } else {
      showInspector();
    }
  }, [hideInspector, showInspector]);

  const splitView = useMemo(
    () => ({
      isCollapsed: splitLayout.isCollapsed,
      displayMode: splitLayout.displayMode,
      showSidebar,
      hideSidebar,
      isInspectorVisible,
      showInspector,
      hideInspector,
    }),
    [splitLayout, showSidebar, hideSidebar, isInspectorVisible, showInspector, hideInspector],
  );

  useLayoutEffect(() => {
    if (tabName === undefined) return;
    reportTabSplitLayout(tabName, {
      ...splitLayout,
      hasInspector,
      isInspectorVisible,
    });
  }, [tabName, splitLayout, hasInspector, isInspectorVisible]);

  useLayoutEffect(() => {
    if (tabName === undefined) return;
    const controller: TabSplitController = {
      isCollapsed: () => latestRef.current.isCollapsed,
      displayMode: () =>
        sidebarDrag.isOpen() ? "sidebarOverDetail" : latestRef.current.displayMode,
      showSidebar,
      hideSidebar,
      hasInspector: () => latestRef.current.hasInspector,
      isInspectorVisible: () => latestRef.current.isInspectorVisible,
      showInspector,
      hideInspector,
      toggleInspector,
    };
    registerTabSplitController(tabName, controller);
    return () => {
      unregisterTabSplitController(tabName, controller);
      clearTabSplitLayout(tabName);
    };
  }, [
    tabName,
    sidebarDrag,
    showSidebar,
    hideSidebar,
    showInspector,
    hideInspector,
    toggleInspector,
  ]);

  const dismissGroup = (rootKey: string) => {
    const current = navigation.getState();
    const index = current.routes.findIndex((route) => route.key === rootKey);
    if (index <= 0) return;
    // A sheet opened while this one was closing stays.
    const next = current.routes.findIndex(
      (route, position) => position > index && isPresentedOptions(describe(route, true).options),
    );
    const pages = current.routes.slice(index, next < 0 ? undefined : next);
    navigation.dispatch({
      ...StackActions.pop(pages.length),
      source: pages.at(-1)?.key,
      target: current.key,
    });
  };

  const hasDrawer = drawer !== undefined && Platform.OS === "ios";
  const baseScreens = base.map((route, index) => {
    const descriptor = descriptors[route.key];
    if (descriptor === undefined) {
      throw new Error(`Missing descriptor for ${route.name}`);
    }
    const role = index === 0 ? "sidebar" : "detail";
    return (
      <StackScreen
        key={route.key}
        title={descriptor.options.title ?? route.name}
        headerShown={descriptor.options.headerShown ?? true}
        headerTintColor={descriptor.options.headerTintColor}
        presentation="card"
        onAndroidBackPress={descriptor.options.onAndroidBackPress}
        sharedElementId={descriptor.options.sharedElementId}
        sheetAllowedDetents={undefined}
        sheetInitialDetentIndex={undefined}
        sheetGrabberVisible={undefined}
        sheetCornerRadius={undefined}
        tabBarImage={undefined}
        tabBarSFSymbol={undefined}
        tabBarBadge={undefined}
      >
        <SplitRoleContext.Provider value={role}>{descriptor.render()}</SplitRoleContext.Provider>
        {role === "sidebar" && hasDrawer ? <SidebarMeasure /> : null}
      </StackScreen>
    );
  });

  const sidebar = base[0];
  const sidebarDescriptor = sidebar === undefined ? undefined : descriptors[sidebar.key];
  // Never mount placeholder UI on compact phones where only one column shows.
  let placeholderContent: ReactNode = null;
  if (!splitLayout.isCollapsed && placeholder !== undefined) {
    placeholderContent =
      sidebarDescriptor === undefined ? (
        placeholder
      ) : (
        <NavigationProvider
          route={sidebarDescriptor.route}
          navigation={sidebarDescriptor.navigation}
        >
          <SplitRoleContext.Provider value="detail">{placeholder}</SplitRoleContext.Provider>
        </NavigationProvider>
      );
  }

  const activePane = hasRegisteredInspector
    ? registeredInspector.panes.find((pane) => pane.key === registeredInspector.active)
    : undefined;
  const inspectorTitle = activePane?.title ?? focusedDescriptor?.options.inspectorTitle ?? "";
  const inspectorHeaderShown = activePane?.headerShown ?? true;

  const renderInspectorInner = (presentedInSheet: boolean): ReactNode => {
    if (focusedDescriptor === undefined) return null;
    if (hasRegisteredInspector && nextMountedInspector.mountedKeys.length > 0) {
      const mountedSet = new Set(nextMountedInspector.mountedKeys);
      return (
        <NavigationProvider
          key={focusedDescriptor.route.key}
          route={focusedDescriptor.route}
          navigation={focusedDescriptor.navigation}
        >
          <SplitRoleContext.Provider value="inspector">
            <View layout={{ flex: 1 }}>
              {registeredInspector.panes.map((pane) => {
                if (!mountedSet.has(pane.key)) return null;
                const active = isInspectorVisible && pane.key === registeredInspector.active;
                return (
                  <Activity key={pane.key} mode={active ? "visible" : "hidden"}>
                    <InspectorPaneContext.Provider
                      value={{ active, presentedInSheet, close: hideInspector, closeAndRun }}
                    >
                      <View layout={{ flex: 1 }}>{pane.render()}</View>
                    </InspectorPaneContext.Provider>
                  </Activity>
                );
              })}
            </View>
          </SplitRoleContext.Provider>
        </NavigationProvider>
      );
    }
    if (hasOptionInspector && isInspectorVisible) {
      return (
        <NavigationProvider
          key={focusedDescriptor.route.key}
          route={focusedDescriptor.route}
          navigation={focusedDescriptor.navigation}
        >
          <SplitRoleContext.Provider value="inspector">
            <InspectorPaneContext.Provider
              value={{ active: true, presentedInSheet, close: hideInspector, closeAndRun }}
            >
              {optionInspector}
            </InspectorPaneContext.Provider>
          </SplitRoleContext.Provider>
        </NavigationProvider>
      );
    }
    return null;
  };
  const inspectorColumnContent = inspectorColumnSupported ? renderInspectorInner(false) : null;
  const inspectorSheetContent = inspectorSheetOpen ? renderInspectorInner(true) : null;

  const sheetStackOf = (routes: Route[]) => (
    <GroupStack navigation={navigation as never} stateKey={state.key}>
      {routes.map((route) => {
        const descriptor = descriptors[route.key];
        if (descriptor === undefined) throw new Error(`Missing descriptor for ${route.name}`);
        return (
          <StackScreen
            key={route.key}
            title={descriptor.options.title ?? route.name}
            headerShown={descriptor.options.headerShown ?? true}
            headerTintColor={descriptor.options.headerTintColor}
            presentation="card"
            onAndroidBackPress={descriptor.options.onAndroidBackPress}
            sharedElementId={descriptor.options.sharedElementId}
            sheetAllowedDetents={undefined}
            sheetInitialDetentIndex={undefined}
            sheetGrabberVisible={undefined}
            sheetCornerRadius={undefined}
            tabBarImage={undefined}
            tabBarSFSymbol={undefined}
            tabBarBadge={undefined}
          >
            <SplitRoleContext.Provider value="sheet">
              {descriptor.render()}
            </SplitRoleContext.Provider>
          </StackScreen>
        );
      })}
    </GroupStack>
  );

  return render(
    <SplitViewContext.Provider value={splitView}>
      <InspectorColumnSupportedContext.Provider value={wideColumnSupported}>
        <ListColumnSupportedContext.Provider value={listColumnSupported}>
          <SplitInspectorRegistryContext.Provider value={inspectorRegistry}>
            <SidebarDragContext value={hasDrawer ? sidebarDrag : null}>
              <NativeSplitHost
                split={split}
                collapsed={collapsed}
                displayMode={displayMode}
                splitBehavior={splitBehavior}
                showsSidebarToggle={showsSidebarToggle}
                sidebarWidth={sidebarWidth}
                minimumSidebarWidth={minimumSidebarWidth}
                maximumSidebarWidth={maximumSidebarWidth}
                inspectorVisible={isInspectorColumnVisible}
                inspectorWidth={inspectorColumn}
                minimumDetailWidth={minimumDetailWidth}
                layout={{ flex: 1 }}
              >
                <StackScreen
                  key="placeholder"
                  title=""
                  headerShown={sidebarDescriptor?.options.headerShown ?? true}
                  headerTintColor={sidebarDescriptor?.options.headerTintColor}
                  presentation="card"
                  sharedElementId={undefined}
                  sheetAllowedDetents={undefined}
                  sheetInitialDetentIndex={undefined}
                  sheetGrabberVisible={undefined}
                  sheetCornerRadius={undefined}
                  tabBarImage={undefined}
                  tabBarSFSymbol={undefined}
                  tabBarBadge={undefined}
                >
                  {placeholderContent}
                </StackScreen>
                <StackScreen
                  key="inspector"
                  title={inspectorTitle}
                  headerShown={inspectorHeaderShown}
                  headerTintColor={focusedDescriptor?.options.headerTintColor}
                  presentation="modal"
                  sharedElementId={undefined}
                  sheetAllowedDetents={undefined}
                  sheetInitialDetentIndex={undefined}
                  sheetGrabberVisible={undefined}
                  sheetCornerRadius={undefined}
                  tabBarImage={undefined}
                  tabBarSFSymbol={undefined}
                  tabBarBadge={undefined}
                >
                  {inspectorColumnContent}
                </StackScreen>
                {baseScreens}
              </NativeSplitHost>
            </SidebarDragContext>
            {hasDrawer && !splitLayout.isCollapsed && sidebarDescriptor !== undefined ? (
              <SidebarDrawer
                drag={sidebarDrag}
                split={split}
                splitView={splitView}
                chatKey={rootDetailKey}
                window={parentSize.width}
              >
                <SingleScreenStack
                  title={sidebarDescriptor.options.title ?? sidebarDescriptor.route.name}
                  headerShown={sidebarDescriptor.options.headerShown ?? true}
                  headerTintColor={sidebarDescriptor.options.headerTintColor}
                >
                  <NavigationProvider
                    route={sidebarDescriptor.route}
                    navigation={sidebarDescriptor.navigation}
                  >
                    <SplitRoleContext.Provider value="sidebar">{drawer}</SplitRoleContext.Provider>
                  </NavigationProvider>
                </SingleScreenStack>
              </SidebarDrawer>
            ) : null}
            {inspectorSheetOpen && focusedDescriptor !== undefined ? (
              <PresentedGroup
                key={`inspector-sheet:${focusedDescriptor.route.key}`}
                presentation="inspectorSheet"
                detents={Platform.OS === "ios" ? [0.6, 1] : [0.6, 0.95]}
                onDismiss={hideInspector}
              >
                <SingleScreenStack
                  title={inspectorTitle}
                  headerShown={inspectorHeaderShown}
                  headerTintColor={focusedDescriptor.options.headerTintColor}
                >
                  {inspectorSheetContent}
                </SingleScreenStack>
              </PresentedGroup>
            ) : null}
            {presented.map((routes) => {
              const root = routes[0];
              if (root === undefined) return null;
              const options = descriptors[root.key]?.options ?? {};
              return (
                <PresentedGroup
                  key={root.key}
                  presentation={options.presentation ?? "formSheet"}
                  detents={options.sheetDetents ?? []}
                  fitsContent={options.sheetFitsContent === true}
                  onDismiss={() => dismissGroup(root.key)}
                >
                  {sheetStackOf(routes)}
                </PresentedGroup>
              );
            })}
          </SplitInspectorRegistryContext.Provider>
        </ListColumnSupportedContext.Provider>
      </InspectorColumnSupportedContext.Provider>
    </SplitViewContext.Provider>,
  );
}

/** Single-screen native navigation stack inside a `PresentedGroup`, for its title bar. */
export function SingleScreenStack(props: {
  readonly title: string;
  readonly headerShown: boolean;
  readonly headerTintColor?: SheetSplitNavigationOptions["headerTintColor"];
  readonly children: ReactNode;
}) {
  const parent = useRootContext();
  const [stack] = useState(() => new NavigationStack());
  useLayoutEffect(() => {
    stack.attachTo(parent);
    return () => {
      stack.removeFromParent();
    };
  }, [stack, parent]);
  return (
    <NativeStackHost stack={stack} layout={{ flex: 1 }}>
      <StackScreen
        key="root"
        title={props.title}
        headerShown={props.headerShown}
        headerTintColor={props.headerTintColor}
        presentation="card"
        sharedElementId={undefined}
        sheetAllowedDetents={undefined}
        sheetInitialDetentIndex={undefined}
        sheetGrabberVisible={undefined}
        sheetCornerRadius={undefined}
        tabBarImage={undefined}
        tabBarSFSymbol={undefined}
        tabBarBadge={undefined}
      >
        {props.children}
      </StackScreen>
    </NativeStackHost>
  );
}

type SheetSplitTypeBag<ParamList extends ParamListBase> = {
  ParamList: ParamList;
  NavigatorID: undefined;
  State: StackNavigationState<ParamList>;
  ScreenOptions: SheetSplitNavigationOptions;
  EventMap: {};
  NavigationList: {
    [RouteName in keyof ParamList]: SplitNavigationProp<ParamList, RouteName>;
  };
  Navigator: typeof SheetSplitNavigator;
};

export const createSheetSplitNavigator: <ParamList extends ParamListBase>() => TypedNavigator<
  SheetSplitTypeBag<ParamList>
> = createNavigatorFactory(SheetSplitNavigator);
