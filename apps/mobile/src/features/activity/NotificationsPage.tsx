import type { ActivityItem, ActivityPlace } from "@t3tools/client-runtime/activity";
import { notificationsLabel, waitingCountText } from "@t3tools/client-runtime/home-sections";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { cn } from "../../lib/cn";
import { HomePageList, type HomePageProps } from "../home/HomePageList";
import { HomePageTitle } from "../home/HomePageTitle";
import { PutAwayPageAction } from "../home/PutAway";
import { useTopicProjectsRefresh } from "../topicProjects/useTopicProjects";
import { useNotificationRows } from "./useNotificationRows";

/** What every project finished and what agents ask, newest first, and what the user put away. */
export function NotificationsPage(
  props: HomePageProps & {
    /** The chat beside the list, if there is room for one. */
    readonly openChatKey: string | null;
    readonly onOpenChat: (chat: ActivityPlace["chatRef"]) => void;
    readonly onOpenRun: (run: NonNullable<ActivityItem["run"]>) => void;
  },
) {
  const gt = useGT();
  const m = useMessages();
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
      testID="notifications-page"
      page={showsPutAway ? null : "notifications"}
      rows={rows}
      estimatedRowSize={showsPutAway ? 48 : 84}
      watchedRow={newestKey}
      onWatchedRowShown={setShowsNewest}
      onEndReached={loadMore}
      header={
        <HomePageTitle
          pane={pane}
          count={{
            text: waitingCountText(waitingCount),
            label: notificationsLabel(waitingCount, false, m),
          }}
          action={
            <>
              {markAllRead === null ? null : (
                <Pressable
                  accessibilityRole="button"
                  className="min-h-12 justify-center px-2 active:opacity-60"
                  onPress={markAllRead}
                >
                  <Text
                    className={cn(
                      "text-sm font-t3-medium",
                      pane === "sidebar" ? "text-drawer-foreground-muted" : "text-foreground-muted",
                    )}
                  >
                    {gt`Mark all as read`}
                  </Text>
                </Pressable>
              )}
              <PutAwayPageAction
                pane={pane}
                putAway={putAway}
                backLabel={gt`Back to notifications`}
                testID="notifications-put-away"
              />
            </>
          }
        >
          {gt`Notifications`}
        </HomePageTitle>
      }
      empty={
        isLoading ? null : (
          <EmptyState
            variant="plain"
            title={gt`Nothing new`}
            detail={gt`What your projects finish and ask you shows up here.`}
          />
        )
      }
      renderRow={renderRow}
    />
  );
}
