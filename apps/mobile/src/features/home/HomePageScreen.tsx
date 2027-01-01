import { use, useState } from "react";
import { Platform, View } from "react-native";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { cn } from "../../lib/cn";
import { NativePrimaryColumnContext, useIsTabShown } from "../../native/v5-workspace-context";
import { useActiveNewTask } from "../../state/active-new-task";
import type { HomePage } from "../layout/workspace/navigation-tab-order";
import { useSidebarRowThreadKey } from "../threads/useSidebarRowThreadKey";
import { HomePageContent } from "./HomePageContent";
import type { OpenThread } from "./HostPressurePill";
import { RecentSearchList } from "./RecentSearchList";
import { ThreadUndoNotice } from "./ThreadUndoNotice";
import { useHomeInsets } from "./useHomeInsets";

/** A page of Home other than its threads, on a screen or column of its own. */
export function HomePageScreen(props: {
  readonly page: Exclude<HomePage, "threads">;
  /** On screen, not under a chat, another page or search results. */
  readonly isVisible: boolean;
  /** The search is open and has nothing to look for yet. */
  readonly isSearchOpen: boolean;
  readonly onSearch: (query: string) => void;
  readonly onOpenThread: OpenThread;
}) {
  const { isVisible, onOpenThread } = props;
  const [noticeClearance, setNoticeClearance] = useState(0);
  const { isSidebar, fullSwipeWidth, contentSides, list } = useHomeInsets(noticeClearance);
  const openChatKey = use(NativePrimaryColumnContext)?.selectedThreadKey ?? null;
  const rowThreadKey = useSidebarRowThreadKey(openChatKey);
  const isTabShown = useIsTabShown();
  const isStarting = useActiveNewTask() !== null;
  const surface = isSidebar ? "drawer" : "screen";
  return (
    <View
      className={cn(
        "flex-1",
        Platform.OS === "android" ? "bg-header" : isSidebar ? "bg-drawer" : "bg-screen",
      )}
    >
      <ScreenContent surface="screen">
        <View className="flex-1">
          <HomePageContent
            page={props.page}
            pane={isSidebar ? "sidebar" : "screen"}
            isVisible={isVisible}
            insets={list}
            fullSwipeWidth={fullSwipeWidth}
            selectedThreadKey={isStarting ? null : rowThreadKey}
            openChatKey={isSidebar ? openChatKey : null}
            onOpenThread={onOpenThread}
          />
          <RecentSearchList
            active={props.isSearchOpen}
            onSelect={props.onSearch}
            surface={surface}
            contentInsetAdjustmentBehavior="never"
            contentInset={Platform.OS === "ios" ? { top: list.top } : undefined}
            contentContainerStyle={{
              paddingTop: 8,
              paddingBottom: list.bottom,
              paddingLeft: contentSides?.left ?? 0,
              paddingRight: contentSides?.right ?? 0,
            }}
          />
        </View>
      </ScreenContent>
      <ThreadUndoNotice
        visible={isVisible}
        isAside={isSidebar && isTabShown}
        onOpenThread={onOpenThread}
        onClearanceChange={setNoticeClearance}
      />
    </View>
  );
}
