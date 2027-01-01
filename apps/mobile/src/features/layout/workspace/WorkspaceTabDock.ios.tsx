import { useGT, useMessages } from "gt-react-native";
import { Pressable, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { GlassSurface } from "../../../components/ui/GlassSurface";
import { cn } from "../../../lib/cn";
import { nativeSidebarColumnWidth } from "../../../lib/layout";
import { useDeviceType } from "../../../native/native-layout-metrics";
import { useNavigationTabMarks } from "../../home/HomePageMarks";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { selectedNavigationTab, visibleNavigationTabs } from "./navigation-tab-order";
import {
  NAVIGATION_TAB_ICONS,
  SELECTED_NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useHiddenNavigationTabs,
  useNavigationTabOrder,
} from "./navigation-tabs";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import {
  useFloatingWorkspaceTabs,
  useShowsHomeSidebar,
  useSidebarWorkspaceTabs,
} from "./useSystemWorkspaceTabBar";
import { useWorkspaceCompose } from "./useWorkspaceCompose";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";

/** As high as UIKit's own floating bar, and as far from the edges. */
const BAR = { height: 62, edge: 21, gap: 10 };

/**
 * The workspace tab bar where the system has none: on a page, or in the sidebar column, which it
 * slides with. It is drawn here because the installed app's native bar only knows the sections it
 * was built with.
 */
export function WorkspaceTabDock(props: { readonly placement: "column" | "window" }) {
  const gt = useGT();
  const m = useMessages();
  const workspace = useWorkspaceTabs()!;
  const { layout } = useAdaptiveWorkspaceLayout();
  const deviceType = useDeviceType();
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  const tabs = [...visibleNavigationTabs(order, hidden), "settings" as const];
  const selectTab = useSelectWorkspaceTab();
  const isMarked = useNavigationTabMarks();
  const compose = useWorkspaceCompose();
  const isFloating = useFloatingWorkspaceTabs();
  const sidebarTabs = useSidebarWorkspaceTabs();
  const homeSidebar = useShowsHomeSidebar();
  if (homeSidebar) return null;
  // Floating tabs carry compose beside them, and a split view keeps it in its sidebar.
  const showsCompose =
    isFloating || sidebarTabs === "picker" || (deviceType === "pad" && layout.usesSplitView);
  const selected = selectedNavigationTab(
    order,
    workspace.state.selectedTab,
    workspace.settingsOpen,
    hidden,
  );
  const width =
    props.placement === "column"
      ? undefined
      : layout.usesSplitView
        ? nativeSidebarColumnWidth(layout)
        : windowWidth;
  return (
    <View
      pointerEvents="box-none"
      className="absolute left-0 flex-row items-center"
      style={{
        bottom: Math.max(insets.bottom - 13, BAR.edge),
        gap: BAR.gap,
        paddingHorizontal: BAR.edge,
        ...(width === undefined ? { right: 0 } : { width }),
      }}
    >
      <GlassSurface
        accessibilityRole="tablist"
        className="min-w-0 flex-1 flex-row p-1"
        style={{ height: BAR.height, borderRadius: BAR.height / 2 }}
      >
        {tabs.map((tab) => {
          const isSelected = tab === selected;
          const label = tab === "settings" ? gt`Settings` : m(WORKSPACE_TAB_LABELS[tab]);
          const icon = tab === "settings" ? "gearshape" : NAVIGATION_TAB_ICONS[tab];
          const selectedIcon = tab === "settings" ? undefined : SELECTED_NAVIGATION_TAB_ICONS[tab];
          return (
            <Pressable
              key={tab}
              testID={`workspace-tab-${tab}`}
              accessibilityRole="tab"
              accessibilityLabel={isMarked(tab) ? gt`${{ section: label }}, new` : label}
              accessibilityState={{ selected: isSelected }}
              className={cn(
                "h-full flex-1 items-center justify-center rounded-full active:opacity-60",
                isSelected && "bg-subtle-strong",
              )}
              onPress={() => selectTab(tab)}
            >
              <View>
                <SymbolView
                  name={(isSelected ? selectedIcon : undefined) ?? icon}
                  size={24}
                  tintColorClassName={isSelected ? "accent-primary" : "accent-foreground"}
                  type="monochrome"
                />
                {isMarked(tab) ? (
                  <View className="absolute -right-1.5 -top-1 size-2.5 rounded-full bg-primary" />
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </GlassSurface>
      {compose !== null && showsCompose ? (
        <GlassSurface
          style={{ height: BAR.height, width: BAR.height, borderRadius: BAR.height / 2 }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={compose.label}
            className="flex-1 items-center justify-center active:opacity-60"
            onPress={compose.onPress}
          >
            <SymbolView
              name="square.and.pencil"
              size={23}
              tintColorClassName="accent-foreground"
              type="monochrome"
            />
          </Pressable>
        </GlassSurface>
      ) : null}
    </View>
  );
}
