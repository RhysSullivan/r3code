import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { mentionedGroupsAtom } from "../../state/agentGroups.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import type { HomePageRow } from "../home/HomePageList.tsx";
import { GroupChatRow } from "./GroupChatRow.tsx";
import { useAgentGroupFeed } from "./useAgentGroups.ts";

/**
 * The chats agents have with each other, the one last written in first. The same for the page and
 * for the sidebar.
 */
export function useGroupChatRows(input: {
  readonly pane: "screen" | "sidebar";
  /** The chat beside the list, if there is room for one. */
  readonly openChatKey: string | null;
  readonly onOpenChat: (chat: ScopedThreadRef) => void;
}) {
  const { items, hasMore, isLoading, showMore } = useAgentGroupFeed();
  const mentions = useAtomValue(mentionedGroupsAtom).split("\n");
  const groupByKey = new Map(
    items.map((group) => [
      scopedThreadKey(scopeThreadRef(group.environmentId, group.threadId)),
      group,
    ]),
  );
  // As text, so that the list keeps its rows while the same chats only go on.
  const keys = JSON.stringify([...groupByKey.keys()]);
  const rows = (JSON.parse(keys) as string[]).map((key): HomePageRow => ({ key, type: "group" }));
  return {
    rows,
    isLoading,
    loadMore: () => {
      if (hasMore) showMore();
    },
    renderRow: (key: string) => {
      const group = groupByKey.get(key);
      return group === undefined ? null : (
        <GroupChatRow
          pane={input.pane}
          group={group}
          isMentioned={mentions.includes(key)}
          isOpen={input.openChatKey === key}
          onPress={() => {
            impactHaptic();
            input.onOpenChat(scopeThreadRef(group.environmentId, group.threadId));
          }}
        />
      );
    },
  };
}

/** Whether one of them mentions the user, for the dot on the tab and on the section's title. */
export const useGroupChatNews = (): boolean => useAtomValue(mentionedGroupsAtom) !== "";
