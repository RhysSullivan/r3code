import type { ActivityItem, ActivityPlace } from "@t3tools/client-runtime/activity";
import { waitingCountText } from "@t3tools/client-runtime/home-sections";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { HomePageEmpty } from "../home/HomePageEmpty.tsx";
import { HomePageList, type HomePageProps } from "../home/HomePageList.tsx";
import { HomePageTitle } from "../home/HomePageTitle.tsx";
import { PutAwayPageAction } from "../home/PutAway.tsx";
import { useTopicProjectsRefresh } from "../topicProjects/useTopicProjects.ts";
import { useNotificationRows } from "./useNotificationRows.tsx";

const MARK_ALL_READ_LAYOUT = {
  minHeight: rem(3),
  justifyContent: "center",
  paddingLeft: rem(0.5),
  paddingRight: rem(0.5),
} as const;

/** What every project finished and what agents ask, newest first, and what the user put away. */
export function NotificationsPage(
  props: HomePageProps & {
    /** The chat beside the list, if there is room for one. */
    readonly openChatKey: string | null;
    readonly onOpenChat: (chat: ActivityPlace["chatRef"]) => void;
    readonly onOpenRun: (run: NonNullable<ActivityItem["run"]>) => void;
  },
) {
  const m = useMessages();
  const theme = useTheme();
  const textSize = useTextRoles();
  const { openChatKey, onOpenChat, onOpenRun, ...page } = props;
  const { isVisible, pane } = page;
  const [showsNewest, setShowsNewest] = useState(false);
  useTopicProjectsRefresh(isVisible);
  const { waitingCount, ...list } = useNotificationRows({
    pane,
    isVisible,
    isNewestShown: showsNewest,
    isFolded: false,
    openChatKey,
    onOpenChat,
    onOpenRun,
  });
  const { rows, newestKey, renderRow, loadMore, markAllRead, putAway, isLoading } = list;
  const showsPutAway = putAway?.isShown === true;
  return (
    <HomePageList
      {...page}
      // Each of the two lists has a place of its own.
      key={showsPutAway ? "put-away" : "active"}
      page={showsPutAway ? null : "notifications"}
      rows={rows}
      renderRow={renderRow}
      estimatedRowSize={showsPutAway ? 48 : 84}
      watchedRow={newestKey}
      onWatchedRowShown={setShowsNewest}
      onEndReached={loadMore}
      header={
        <HomePageTitle
          pane={pane}
          count={waitingCountText(waitingCount)}
          action={
            <>
              {markAllRead === null ? null : (
                <Pressable onPress={markAllRead} layout={MARK_ALL_READ_LAYOUT}>
                  <Text
                    fontSize={textSize("footnote")}
                    fontWeight="medium"
                    color={pane === "sidebar" ? theme.drawerForegroundMuted : theme.muted}
                  >
                    {m(msg("Mark all as read"))}
                  </Text>
                </Pressable>
              )}
              <PutAwayPageAction
                pane={pane}
                putAway={putAway}
                backLabel={m(msg("Back to notifications"))}
              />
            </>
          }
        >
          {m(msg("Notifications"))}
        </HomePageTitle>
      }
      empty={
        isLoading ? null : (
          <HomePageEmpty
            title={m(msg("Nothing new"))}
            detail={m(msg("What your projects finish and ask you shows up here."))}
          />
        )
      }
    />
  );
}
