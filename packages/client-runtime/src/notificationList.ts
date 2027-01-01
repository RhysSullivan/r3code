import {
  type ActivityAction,
  type ActivityItem,
  type ActivityPlace,
  type ActivityReading,
  afterLeaving,
  isActivityUnread,
  type LookedAtChat,
  NEW_ACTIVITY_READING,
  withOpened,
  withoutLookedAt,
  withRead,
  waitsForUser,
} from "./activity.ts";
import type { ActivityList, ActivityWayBack } from "./state/activity.ts";

/** Long enough that the user did not only scroll past. */
export const NOTIFICATION_LOOK_MS = 1_000;

const SNOOZED = "shelf:snoozed";
const SETTLED = "shelf:settled";

/** The heading a row stands for, if it is no message. */
export const notificationShelfOf = (key: string): "snoozed" | "settled" | null =>
  key === SNOOZED ? "snoozed" : key === SETTLED ? "settled" : null;

export interface NotificationRow {
  readonly key: string;
  readonly type: "shelf" | "slim" | "message";
}

/** What a list of notifications remembers for as long as it is mounted. */
export interface NotificationListState {
  readonly reading: ActivityReading;
  readonly lookedAt: LookedAtChat | null;
  readonly wantsPutAway: boolean;
  /** What was last opened from here. */
  readonly opened: { readonly key: string; readonly project: string } | null;
  /** While a message opened from here covers the list. */
  readonly isAway: boolean;
  readonly isVisible: boolean;
  readonly openChatKey: string | null;
}

interface Surroundings {
  readonly isVisible: boolean;
  /** The chat beside the list, if there is room for one. */
  readonly openChatKey: string | null;
}

export const newNotificationList = (surroundings: Surroundings): NotificationListState => ({
  reading: NEW_ACTIVITY_READING,
  lookedAt: null,
  wantsPutAway: false,
  opened: null,
  isAway: false,
  ...surroundings,
});

/**
 * The list after something around it changed, and what of the messages it has a row for: not what
 * comes into the chat the user has in front of them, until they leave it.
 */
export function followNotificationList(
  before: NotificationListState,
  {
    items,
    isVisible,
    openChatKey,
    isInFront,
    time,
  }: Surroundings &
    Pick<ActivityList, "items"> & {
      /** The user has the app in front of them. */
      readonly isInFront: boolean;
      readonly time: () => string;
    },
): { readonly state: NotificationListState; readonly items: ReadonlyArray<ActivityItem> } {
  let state = before;
  if (before.isVisible !== isVisible || before.openChatKey !== openChatKey) {
    const isElsewhere =
      openChatKey === null
        ? before.isVisible && !isVisible && !before.isAway
        : openChatKey !== before.openChatKey && openChatKey !== before.opened?.project;
    state = {
      ...before,
      isVisible,
      openChatKey,
      isAway: before.isAway && !isVisible,
      // The user went on to something else, so what they left in the chats they were in counts as read.
      reading: isElsewhere ? NEW_ACTIVITY_READING : before.reading,
    };
  }
  const shown = withoutLookedAt(items, isInFront ? openChatKey : null, state.lookedAt, time);
  if (shown.chat !== state.lookedAt) state = { ...state, lookedAt: shown.chat };
  return { state, items: shown.items };
}

/** The user opened a message from the list. */
export const withOpenedNotification = (
  state: NotificationListState,
  { key, project }: Pick<ActivityItem, "key" | "project">,
  { visits }: Pick<ActivityList, "visits">,
  at: string,
): NotificationListState => ({
  ...state,
  opened: { key, project },
  isAway: true,
  reading: withOpened(state.reading, { key, project }, visits, at),
});

/** The user marked these as read. */
export const withReadNotifications = (
  state: NotificationListState,
  items: ReadonlyArray<Pick<ActivityItem, "key">>,
): NotificationListState => ({ ...state, reading: withRead(state.reading, items) });

const keysOf = (items: ReadonlyArray<ActivityItem>) => items.map(({ key }) => key);
const shelf = (key: string, items: ReadonlyArray<ActivityItem>) =>
  items.length === 0 ? [] : [key, ...keysOf(items)];

/** What the list shows of `activity`, or in its place what the user put away. */
export function viewNotificationList(
  state: NotificationListState,
  activity: Pick<ActivityList, "snoozed" | "settled" | "settledCount" | "visits">,
  items: ReadonlyArray<ActivityItem>,
  isFolded: boolean,
) {
  const hasPutAway = activity.snoozed.length + activity.settledCount > 0;
  const showsPutAway = state.wantsPutAway && hasPutAway && !isFolded;
  const byKey = new Map(
    [...items, ...activity.snoozed, ...activity.settled].map((item) => [item.key, item]),
  );
  const unread = items.filter((item) => isActivityUnread(item, state.reading, activity.visits));
  const unreadKeys = new Set(keysOf(unread));
  return {
    hasPutAway,
    showsPutAway,
    itemOf: (key: string) => byKey.get(key),
    unread,
    waitingCount: items.filter(waitsForUser).length,
    isUnread: (item: Pick<ActivityItem, "key">) => unreadKeys.has(item.key),
    /** For `notificationRows`: text, so that the rows hold still while the same messages only change. */
    rowKeys: JSON.stringify(
      showsPutAway
        ? [true, ...shelf(SNOOZED, activity.snoozed), ...shelf(SETTLED, activity.settled)]
        : [false, ...keysOf(items)],
    ),
  };
}

export function notificationRows(rowKeys: string): ReadonlyArray<NotificationRow> {
  const [isPutAway, ...keys] = JSON.parse(rowKeys) as [boolean, ...string[]];
  const type = isPutAway ? "slim" : "message";
  return keys.map((key) => ({
    key,
    type: notificationShelfOf(key) === null ? type : "shelf",
  }));
}

/** A message with the chat it leads to. */
export interface PlacedNotification {
  readonly item: ActivityItem;
  readonly place: ActivityPlace;
}

/**
 * What to open in place of a message the user is done with, while it is the one beside the list.
 * Null where they stay in the list and pick the next one, as after settling a thread.
 */
export function notificationAfter(
  item: ActivityItem,
  action: ActivityAction,
  lists: ReadonlyArray<ReadonlyArray<ActivityItem>>,
  placeOf: ActivityList["placeOf"],
): PlacedNotification | null {
  if (action.type !== "settle" && action.type !== "snooze") return null;
  const shown = lists.find((list) => list.includes(item));
  if (shown === undefined) return null;
  const next = afterLeaving(
    shown,
    shown.map(({ id }) => id),
    item.id,
  );
  const place = next === null ? undefined : placeOf(next);
  return next === null || place === undefined ? null : { item: next, place };
}

/** From `next`, which opened in its place, back to `left`, as long as the user is still there. */
export const notificationWayBack = (
  left: PlacedNotification,
  next: PlacedNotification,
  /** What was opened from the list last, unless the user is in another chat by now. */
  readOpened: () => PlacedNotification | null,
  goTo: (notification: PlacedNotification) => void,
): ActivityWayBack => {
  const isAt = ({ item }: PlacedNotification) => readOpened()?.item.id === item.id;
  return {
    stay: () => {
      if (isAt(next)) goTo(left);
    },
    undo: () => {
      const before = readOpened();
      goTo(left);
      return () => {
        if (before !== null && isAt(left)) goTo(before);
      };
    },
  };
};
