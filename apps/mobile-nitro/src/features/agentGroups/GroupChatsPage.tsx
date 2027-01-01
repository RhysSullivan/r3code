import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { HomePageEmpty } from "../home/HomePageEmpty.tsx";
import { HomePageList, type HomePageProps } from "../home/HomePageList.tsx";
import { HomePageTitle } from "../home/HomePageTitle.tsx";
import { useAgentGroupEnvironmentIds } from "./useAgentGroups.ts";
import { useGroupChatRows } from "./useGroupChatRows.tsx";

/** The chats agents have with each other, the one last written in first. */
export function GroupChatsPage(
  props: HomePageProps & {
    /** The chat beside the list, if there is room for one. */
    readonly openChatKey: string | null;
    readonly onOpenChat: (chat: ScopedThreadRef) => void;
  },
) {
  const m = useMessages();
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
      page="groupChats"
      rows={rows}
      renderRow={renderRow}
      estimatedRowSize={64}
      onEndReached={loadMore}
      header={<HomePageTitle pane={page.pane}>{m(msg("Group chats"))}</HomePageTitle>}
      empty={
        isOn && isLoading ? null : (
          <HomePageEmpty
            title={isOn ? m(msg("No group chats yet")) : m(msg("Group chats are off"))}
            detail={
              isOn
                ? m(msg("Agents start one when their work concerns several of them."))
                : m(msg("Turn them on in Settings → Labs."))
            }
          />
        )
      }
    />
  );
}
