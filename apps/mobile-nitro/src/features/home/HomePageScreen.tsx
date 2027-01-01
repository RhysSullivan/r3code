import { useState } from "react";
import { View } from "nitro-ui-renderer";

import type { HomePage } from "../../navigation/navigationTabs.ts";
import { useListBottomPadding } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { NotificationsPage } from "../activity/NotificationsPage.tsx";
import { GroupChatsPage } from "../agentGroups/GroupChatsPage.tsx";
import { ProjectsPage } from "../topicProjects/ProjectsPage.tsx";
import type { HomePageProps } from "./HomePageList.tsx";
import type { HomeChats } from "./HomeRouteScreen.tsx";
import { HostPressurePill } from "./HostPressurePill.tsx";

const LIST_END_GAP = 16;

/** A page of Home other than its threads. */
export function HomePageScreen(
  props: HomeChats & {
    readonly page: Exclude<HomePage, "threads">;
    readonly isSidebar: boolean;
    /** On screen, not under a chat, another page or search results. */
    readonly isVisible: boolean;
  },
) {
  const { isSidebar, isVisible } = props;
  const theme = useTheme();
  const [noticeClearance, setNoticeClearance] = useState(0);
  const { left, right } = useSafeArea("left", "right");
  const bottom = useListBottomPadding(LIST_END_GAP, noticeClearance);
  const shared: HomePageProps = {
    pane: isSidebar ? "sidebar" : "screen",
    isVisible,
    insets: { bottom, left, right },
    fullSwipeWidth: undefined,
  };
  return (
    <View layout={{ flex: 1 }} style={{ background: isSidebar ? theme.drawer : theme.screen }}>
      <HomePageContent {...props} shared={shared} />
      {isVisible ? (
        <HostPressurePill
          onClearanceChange={setNoticeClearance}
          onOpenThread={({ environmentId, threadId }) =>
            props.onOpenChat({ environmentId, threadId })
          }
        />
      ) : null}
    </View>
  );
}

function HomePageContent(
  props: HomeChats & {
    readonly page: Exclude<HomePage, "threads">;
    readonly shared: HomePageProps;
  },
) {
  const { shared, onOpenChat, openChatKey } = props;
  switch (props.page) {
    case "projects":
      return (
        <ProjectsPage
          {...shared}
          selectedThreadKey={props.selectedThreadKey}
          onOpenThread={props.onOpenThread}
        />
      );
    case "notifications":
      return (
        <NotificationsPage
          {...shared}
          openChatKey={openChatKey}
          onOpenChat={onOpenChat}
          onOpenRun={props.onOpenRun}
        />
      );
    case "groupChats":
      return <GroupChatsPage {...shared} openChatKey={openChatKey} onOpenChat={onOpenChat} />;
  }
}
