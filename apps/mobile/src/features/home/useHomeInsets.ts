import { use } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { usePaneRole } from "../../components/ui/Pane";
import { useContentTopInset } from "../../components/ui/useBarInset";
import {
  ANDROID_READING_MAX_WIDTH,
  deriveCenteredContentHorizontalPadding,
} from "../../lib/layout";
import {
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../native/native-layout-metrics";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import { FabTopContext } from "./FabScrollContext";

/** What bars, a notice and the edges of the screen or column cover of a list on Home. */
export function useHomeInsets(noticeClearance: number) {
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const primaryColumn = use(NativePrimaryColumnContext);
  const isSidebar = usePaneRole() === "sidebar" && primaryColumn !== null;
  const workspace = useWorkspaceTabControls();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const screenMetrics = useNativeLayoutMetrics();
  const insets = useSafeAreaInsets();
  const top = useContentTopInset();
  const fabTop = use(FabTopContext);
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const contentSides = usesNativeWorkspaceColumns
    ? (columnMetrics ?? screenMetrics)?.safeArea
    : undefined;
  // Wide Android lists need reading-width gutters to clear edges and camera cutouts.
  const { width: windowWidth } = useWindowDimensions();
  const androidGutter =
    Platform.OS === "android"
      ? deriveCenteredContentHorizontalPadding({
          viewportWidth: windowWidth,
          maxContentWidth: ANDROID_READING_MAX_WIDTH,
          minimumPadding: 0,
        })
      : 0;
  const iosBottomClearance = Math.max(
    columnMetrics?.safeArea.bottom ?? insets.bottom,
    24,
    workspace?.bottomClearance ?? 0,
  );
  const bottom = Math.max(
    noticeClearance,
    Platform.OS === "ios"
      ? iosBottomClearance
      : floatingTabsEnabled && workspace
        ? workspace.bottomClearance
        : Math.max(insets.bottom, 16, (fabTop ?? 0) + 12),
  );
  const edge = isSidebar ? 8 : 0;
  return {
    isSidebar,
    fullSwipeWidth: primaryColumn && columnMetrics ? columnMetrics.width - 20 : undefined,
    contentSides,
    iosBottomClearance,
    list: {
      top,
      bottom,
      left: (contentSides?.left ?? 0) + edge + androidGutter,
      right: (contentSides?.right ?? 0) + edge + androidGutter,
    },
  };
}
