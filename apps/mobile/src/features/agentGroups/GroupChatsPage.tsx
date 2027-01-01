import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";

import { EmptyState } from "../../components/ui/EmptyState";
import { HomePageList, type HomePageProps } from "../home/HomePageList";
import { HomePageTitle } from "../home/HomePageTitle";
import { useAgentGroupEnvironmentIds } from "./agentGroupsApi";
import { useGroupChatRows } from "./useGroupChatRows";

/** The chats agents have with each other, the one last written in first. */
export function GroupChatsPage(
  props: HomePageProps & {
    /** The chat beside the list, if there is room for one. */
    readonly openChatKey: string | null;
    readonly onOpenChat: (chat: ScopedThreadRef) => void;
  },
) {
  const gt = useGT();
  const { openChatKey, onOpenChat, ...page } = props;
  const isOn = useAgentGroupEnvironmentIds().length > 0;
  const { rows, isLoading, loadMore, renderRow } = useGroupChatRows({
    pane: page.pane,
    openChatKey,
    onOpenChat,
  });
  return (
    <HomePageList
      {...page}
      testID="group-chats-page"
      page="groupChats"
      rows={rows}
      estimatedRowSize={64}
      onEndReached={loadMore}
      header={<HomePageTitle pane={page.pane}>{gt`Group chats`}</HomePageTitle>}
      empty={
        isOn && isLoading ? null : (
          <EmptyState
            variant="plain"
            title={isOn ? gt`No group chats yet` : gt`Group chats are off`}
            detail={
              isOn
                ? gt`Agents start one when their work concerns several of them.`
                : gt`Turn them on in Settings → Labs.`
            }
          />
        )
      }
      renderRow={renderRow}
    />
  );
}
