import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigation } from "@react-navigation/native";

import { NotificationsPage } from "../activity/NotificationsPage";
import { GroupChatsPage } from "../agentGroups/GroupChatsPage";
import type { HomePage } from "../layout/workspace/navigation-tab-order";
import { ProjectsPage } from "../topicProjects/ProjectsPage";
import type { HomePageProps } from "./HomePageList";
import type { OpenThread } from "./HostPressurePill";

/** What a page of Home shows, wherever it is. */
export function HomePageContent({
  page,
  selectedThreadKey,
  openChatKey,
  onOpenThread,
  ...shared
}: HomePageProps & {
  readonly page: Exclude<HomePage, "threads">;
  /** The list row of the open thread, or null beside none. */
  readonly selectedThreadKey: string | null;
  /** The chat beside the list, if there is room for one. */
  readonly openChatKey: string | null;
  readonly onOpenThread: OpenThread;
}) {
  const navigation = useNavigation();
  const openChat = ({ environmentId, threadId }: ScopedThreadRef) =>
    onOpenThread({ environmentId: String(environmentId), threadId: String(threadId) });
  switch (page) {
    case "projects":
      return (
        <ProjectsPage
          {...shared}
          selectedThreadKey={selectedThreadKey}
          onOpenThread={({ environmentId, id }) => openChat({ environmentId, threadId: id })}
        />
      );
    case "notifications":
      return (
        <NotificationsPage
          {...shared}
          openChatKey={openChatKey}
          onOpenChat={openChat}
          onOpenRun={({ environmentId, id }) =>
            navigation.navigate("WorkflowRun", { environmentId, runId: id })
          }
        />
      );
    case "groupChats":
      return <GroupChatsPage {...shared} openChatKey={openChatKey} onOpenChat={openChat} />;
  }
}
