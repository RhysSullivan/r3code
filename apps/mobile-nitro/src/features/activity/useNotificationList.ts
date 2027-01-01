import { appAtomRegistry } from "../../state/registry.ts";
import { useAtomValue } from "@effect/atom-react";
import {
  type ActivityAction,
  type ActivityItem,
  type ActivityPlace,
  rememberReply,
  newestOf,
  opens,
} from "@t3tools/client-runtime/activity";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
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
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { topicProjectErrorMessage } from "@t3tools/client-runtime/topic-project-responses";
import { msg } from "gt-i18n";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useStableCallback } from "../../lib/useStableCallback.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import {
  activityListAtom,
  changeActivity,
  seeActivity,
  visitActivity,
} from "../../state/activity.ts";
import { savePreferences } from "../../state/preferences.ts";
import { connectedEnvironmentIdsAtom, threadListEnvironmentsAtom } from "../../state/threadList.ts";
import { showAlert } from "../../ui/uikit.ts";

const isAppInFront = () => currentAppState() === "active";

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
  /**
   * The message the chat about to open is to be answered in, or null where what waits has its own
   * place to answer.
   */
  readonly onAnswer?: (
    chat: ActivityPlace["chatRef"],
    message: ActivityItem["message"] | null,
  ) => void;
  /** Opening a chat closes the list, as where it lies over the chat. */
  readonly closesOnPick?: boolean;
}) {
  const { isVisible, isFolded, openChatKey, onOpenChat, onOpenRun } = input;
  const m = useMessages();
  const [before, setState] = useState(() => newNotificationList({ isVisible, openChatKey }));
  const activity = useAtomValue(activityListAtom(before.wantsPutAway && !isFolded));
  const isInFront = useSyncExternalStore(onAppStateChange, isAppInFront);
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
  const connected = useAtomValue(connectedEnvironmentIdsAtom);

  // Once the newest was on the screen for a moment nothing is new any more, which other devices then learn.
  const newest = newestOf(items)?.key;
  const isLookedAt = isInFront && isVisible && input.isNewestShown && !state.wantsPutAway;
  const [looked, setLooked] = useState<string | undefined>();
  const hasLooked = newest !== undefined && looked === newest;
  useEffect(() => {
    if (!isLookedAt || newest === undefined || hasLooked) return;
    const timer = setTimeout(() => {
      setLooked(newest);
      void savePreferences({ activityMentionsLookedAt: timeNow() });
    }, NOTIFICATION_LOOK_MS);
    return () => clearTimeout(timer);
  }, [isLookedAt, newest, hasLooked]);
  const { unseen } = activity;
  useEffect(() => {
    if (hasLooked) seeActivity(unseen);
  }, [hasLooked, unseen]);

  /** What was opened from here last, as long as the user is in no other chat. */
  const lastOpened = useRef<PlacedNotification>(null);
  useEffect(() => {
    if (lastOpened.current?.place.key !== openChatKey) lastOpened.current = null;
  }, [openChatKey]);

  const open = ({ item, place }: PlacedNotification) => {
    const { chatRef } = place;
    lastOpened.current = { item, place };
    const openedAt = timeNow();
    setState((state) => withOpenedNotification(state, item, activity, openedAt));
    // The chat itself counts a visit up to its last change, and a question that was put off comes
    // back later than that.
    if (isUnread(item)) visitActivity(activity, [item], openedAt);
    const opened = opens(item);
    if (opened.type === "run") return onOpenRun(opened.run);
    if (opened.type === "message") {
      const { message, known } = opened;
      rememberReply(appAtomRegistry, chatRef, item.group?.postId ?? message.id, item.originals);
      requestThreadMessageJump(scopedThreadKey(chatRef), message.id, { known });
    }
    input.onAnswer?.(chatRef, opened.type === "message" ? opened.message : null);
    onOpenChat(chatRef);
  };
  const isOverChat = input.closesOnPick === true;
  /** For later, when much can have changed. */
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
        void showAlert(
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
    /** Holds still while the same messages only change. */
    rows: useMemo(() => notificationRows(rowKeys), [rowKeys]),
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
        isOffline: !connected.includes(environmentId),
        now: activity.now,
        snoozePresets: snoozePresetsByEnvironmentId.get(environmentId),
        onPress: () => open({ item, place }),
        onAct: (action: ActivityAction) => act({ item, place }, isOpen, action),
      };
    },
  };
}
