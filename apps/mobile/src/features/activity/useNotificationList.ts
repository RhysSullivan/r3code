import { useAtomValue } from "@effect/atom-react";
import {
  type ActivityAction,
  type ActivityItem,
  type ActivityPlace,
  rememberReply,
  newestOf,
  opens,
} from "@t3tools/client-runtime/activity";
import {
  followNotificationList,
  newNotificationList,
  NOTIFICATION_LOOK_MS,
  notificationAfter,
  notificationRows,
  notificationShelfOf,
  notificationWayBack,
  type PlacedNotification,
  viewNotificationList,
  withOpenedNotification,
  withReadNotifications,
} from "@t3tools/client-runtime/notification-list";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { sidebarClosesOnPick } from "../../lib/layout";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useStableCallback } from "../../lib/useStableCallback";
import { appAtomRegistry } from "../../state/atom-registry";
import { closeReply } from "../../state/open-reply";
import { saveMobilePreferences } from "../../state/preferences";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { workspaceConnections } from "../../state/workspace";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { requestThreadAnswer } from "../threads/threadAnswer";
import { questionOf } from "../topicProjects/questionOf";
import { topicProjectErrorMessage } from "../topicProjects/topicProjectsApi";
import { activityListAtom, changeActivity, seeActivity, visitActivity } from "./activityApi";

const subscribeAppState = (listener: () => void) => {
  const subscription = AppState.addEventListener("change", listener);
  return () => subscription.remove();
};
const isAppInFront = () => AppState.currentState === "active";

const timeNow = () => new Date().toISOString();

/**
 * What every project finished and what agents ask, newest first, or in its place what the user put
 * away, with what the user does in it.
 */
export function useNotificationList(input: {
  readonly isVisible: boolean;
  /** The user has the one that came last in front of them. */
  readonly isNewestShown: boolean;
  readonly isFolded: boolean;
  /** The chat beside the list, if there is room for one. */
  readonly openChatKey: string | null;
  readonly onOpenChat: (chat: ActivityPlace["chatRef"]) => void;
  readonly onOpenRun: (run: NonNullable<ActivityItem["run"]>) => void;
}) {
  const { isVisible, isFolded, openChatKey, onOpenChat, onOpenRun } = input;
  const m = useMessages();
  const [before, setState] = useState(() => newNotificationList({ isVisible, openChatKey }));
  const activity = useAtomValue(activityListAtom(before.wantsPutAway && !isFolded));
  const isInFront = useSyncExternalStore(subscribeAppState, isAppInFront);
  const { state, items } = followNotificationList(before, {
    items: activity.items,
    isVisible,
    openChatKey,
    isInFront,
    time: timeNow,
  });
  if (state !== before) setState(state);
  const { hasPutAway, showsPutAway, itemOf, unread, waitingCount, isUnread, rowKeys } =
    viewNotificationList(state, activity, items, isFolded);
  const { snoozePresetsByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const connected = useAtomValue(
    workspaceConnections.environmentsAtom,
    (environments) =>
      new Set(
        environments.flatMap(({ connectionState, environmentId }) =>
          connectionState === "connected" ? [environmentId] : [],
        ),
      ),
  );

  // Once the newest was on the screen for a moment nothing is new any more, which other devices then learn.
  const newest = newestOf(items)?.key;
  const isLookedAt = isInFront && isVisible && input.isNewestShown && !state.wantsPutAway;
  const [looked, setLooked] = useState<string | undefined>();
  const hasLooked = newest !== undefined && looked === newest;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times how long the newest message has been on the screen
  useEffect(() => {
    if (!isLookedAt || newest === undefined || hasLooked) return;
    const timer = setTimeout(() => {
      setLooked(newest);
      void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
        activityMentionsLookedAt: timeNow(),
      });
    }, NOTIFICATION_LOOK_MS);
    return () => clearTimeout(timer);
  }, [isLookedAt, newest, hasLooked]);
  const { unseen } = activity;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells each machine what the user has now had on screen, so other devices stop marking it
  useEffect(() => {
    if (hasLooked) seeActivity(unseen);
  }, [hasLooked, unseen]);

  /** What was opened from here last, as long as the user is in no other chat. */
  const lastOpened = useRef<PlacedNotification>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forgets what was opened from here once the user is in another chat, so that a change still on its way does not take them back
  useEffect(() => {
    if (lastOpened.current?.place.key !== openChatKey) lastOpened.current = null;
  }, [openChatKey]);

  const open = ({ item, place }: PlacedNotification) => {
    const { chatRef } = place;
    void Haptics.selectionAsync();
    lastOpened.current = { item, place };
    const openedAt = timeNow();
    setState((state) => withOpenedNotification(state, item, activity, openedAt));
    // The chat itself counts a visit up to its last change, and a question that was put off comes
    // back later than that.
    if (isUnread(item)) visitActivity(activity, [item], openedAt);
    const opened = opens(item);
    if (opened.type === "run") return onOpenRun(opened.run);
    const key = scopedThreadKey(chatRef.environmentId, chatRef.threadId);
    // What waits elsewhere than in a message has its own place to answer.
    if (opened.type !== "message") closeReply();
    else {
      const { message, known } = opened;
      rememberReply(appAtomRegistry, chatRef, item.group?.postId ?? message.id, item.originals);
      requestThreadMessageJump(key, message.id, { known });
      requestThreadAnswer(
        key,
        questionOf({
          by: "captain",
          threadRef: chatRef,
          messageId: message.id,
          text: message.text,
        }),
      );
    }
    onOpenChat(chatRef);
  };
  // As on an unfolded phone held upright. Opening something there would close the list.
  const isOverChat = sidebarClosesOnPick(useAdaptiveWorkspaceLayout().layout);
  /** For later, when the user can have turned the phone. */
  const goBackTo = useStableCallback((notification: PlacedNotification) => {
    if (!(isOverChat && isVisible)) open(notification);
  });
  const act = (left: PlacedNotification, isOpen: boolean, action: ActivityAction) => {
    const { items: active, snoozed, placeOf } = { ...activity, items };
    const next =
      isOpen && !isOverChat
        ? notificationAfter(left.item, action, [active, snoozed], placeOf)
        : null;
    if (next !== null) open(next);
    return changeActivity(activity, left.item, action, {
      onFailure: (failure) =>
        Dialog.alert(
          m(msg("Could not change the notification")),
          topicProjectErrorMessage(failure, m),
        ),
      wayBack:
        next === null
          ? undefined
          : notificationWayBack(left, next, () => lastOpened.current, goBackTo),
    });
  };

  return {
    rows: notificationRows(rowKeys),
    isLoading: activity.isLoading,
    hasProjects: activity.projects.length > 0,
    /** The one that came last. */
    newestKey: newest,
    /** How many wait for the user, in the whole list. */
    waitingCount,
    /** Null while there is nothing left to read. */
    markAllRead:
      unread.length === 0 || showsPutAway
        ? null
        : () => {
            setState((state) => withReadNotifications(state, unread));
            visitActivity(activity, unread, timeNow());
          },
    /** What is snoozed or settled. Null while nothing is. */
    putAway: hasPutAway
      ? {
          isShown: showsPutAway,
          show: (wantsPutAway: boolean) => setState((state) => ({ ...state, wantsPutAway })),
        }
      : null,
    loadMore: () => {
      if (!showsPutAway && activity.hasMore) activity.showMore();
      if (showsPutAway && activity.hasMoreSettled) activity.showMoreSettled();
    },
    /** What stands in a row: a heading, a message, or nothing any more. */
    rowOf: (key: string) => {
      const of = notificationShelfOf(key);
      if (of !== null) return { type: "shelf" as const, of };
      const item = itemOf(key);
      const place = item && activity.placeOf(item);
      if (item === undefined || place === undefined) return null;
      const isOpen = state.opened?.key === key && openChatKey === place.key;
      const { environmentId } = place.chatRef;
      return {
        type: "message" as const,
        item,
        place,
        isUnread: isUnread(item),
        isOpen,
        isOffline: !connected.has(environmentId),
        now: activity.now,
        snoozePresets: snoozePresetsByEnvironmentId.get(environmentId),
        onPress: () => open({ item, place }),
        onAct: (action: ActivityAction) => act({ item, place }, isOpen, action),
      };
    },
  };
}
