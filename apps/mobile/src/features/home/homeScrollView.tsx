import { type ComponentProps, use } from "react";
import { Platform, ScrollView, type ScrollViewProps } from "react-native";

import { usePaneRole } from "../../components/ui/Pane";
import { cn } from "../../lib/cn";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";

function HomeScrollView(props: ComponentProps<typeof ScrollView>) {
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  if (Platform.OS !== "ios") return <ScrollView {...props} />;

  // Register the scroll view explicitly; layout and header siblings hide it from UIKit.
  return (
    <NativeScrollViewMarker style={{ flex: 1 }}>
      <ScrollView
        {...props}
        // UIKit's scroll-edge material needs the scroll view's own surface color.
        className={cn(props.className, sidebarSurface ? "bg-drawer" : "bg-screen")}
      />
    </NativeScrollViewMarker>
  );
}

export function renderHomeScrollView(props: ScrollViewProps) {
  // The list passes its content and ref in these props; keep the marker inside the real ScrollView.
  return <HomeScrollView {...props} />;
}
