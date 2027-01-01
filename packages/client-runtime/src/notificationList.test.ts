import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { ActivityItem, ActivityPlace } from "./activity.ts";
import {
  followNotificationList,
  newNotificationList,
  notificationAfter,
  notificationRows,
  type NotificationListState,
  notificationShelfOf,
  notificationWayBack,
  type PlacedNotification,
  viewNotificationList,
  withOpenedNotification,
  withReadNotifications,
} from "./notificationList.ts";

const time = (minute: number) => `2026-12-28T20:${String(minute).padStart(2, "0")}:00.000Z`;
const item = (id: string, project: string, minute: number, fields: Partial<ActivityItem> = {}) =>
  ({
    id,
    key: id,
    thing: id,
    project,
    at: time(minute),
    title: id,
    state: "active",
    message: { id: MessageId.make(id), text: id },
    ...fields,
  }) as ActivityItem;
const placeOf = ({ project }: ActivityItem): ActivityPlace => ({
  key: project,
  name: project,
  chatRef: { environmentId: EnvironmentId.make("server"), threadId: ThreadId.make(project) },
});
const placed = (of: ActivityItem): PlacedNotification => ({ item: of, place: placeOf(of) });

const lamp = item("lamp", "home", 30);
const paint = item("paint", "home", 20);
const site = item("site", "web", 10);
const items = [lamp, paint, site];
const visits = {};

const follow = (
  state: NotificationListState,
  around: Partial<Parameters<typeof followNotificationList>[1]>,
) =>
  followNotificationList(state, {
    items,
    isVisible: state.isVisible,
    openChatKey: state.openChatKey,
    isInFront: true,
    time: () => time(40),
    ...around,
  });
const unreadOf = (state: NotificationListState) => {
  const { unread, isUnread } = viewNotificationList(
    state,
    { snoozed: [], settled: [], settledCount: 0, visits },
    items,
    false,
  );
  expect(items.filter(isUnread)).toEqual(unread);
  return unread.map(({ key }) => key);
};

describe("what a list of notifications remembers", () => {
  const start = newNotificationList({ isVisible: true, openChatKey: null });

  it("gives the same state back while nothing around it changes", () => {
    expect(follow(start, {}).state).toBe(start);
    const inChat = follow(start, { openChatKey: "home" }).state;
    expect(follow(inChat, {}).state).toBe(inChat);
  });

  it("keeps the other messages of a chat unread while the user goes through them", () => {
    const opened = withOpenedNotification(start, lamp, { visits }, time(40));
    expect(unreadOf(opened)).toEqual(["paint", "site"]);
    // Its chat covers the list on a phone, and the user comes back.
    const covered = follow(opened, { isVisible: false }).state;
    expect(covered.isAway).toBe(true);
    const back = follow(covered, { isVisible: true }).state;
    expect(back.isAway).toBe(false);
    expect(back.reading).toBe(opened.reading);
  });

  it("starts over once the user goes on to something else", () => {
    const opened = withOpenedNotification(start, lamp, { visits }, time(40));
    // The chat it leads to opens beside the list, and then another one.
    const beside = follow(opened, { openChatKey: "home" }).state;
    expect(beside.reading).toBe(opened.reading);
    expect(follow(beside, { openChatKey: "web" }).state.reading.opened.size).toBe(0);
    // Without a chat beside it: another page, with nothing opened from here.
    const back = follow(follow(opened, { isVisible: false }).state, { isVisible: true }).state;
    expect(follow(back, { isVisible: false }).state.reading.opened.size).toBe(0);
  });

  it("leaves out what comes into the chat in front of the user until they leave", () => {
    const { state } = follow(start, { openChatKey: "home" });
    const news = [item("news", "home", 45), ...items];
    expect(follow(state, { items: news }).items).toEqual(items);
    expect(follow(state, { items: news, isInFront: false }).items).toBe(news);
    expect(follow(state, { items: news, openChatKey: null }).items).toBe(news);
  });

  it("marks everything as read at once", () => {
    expect(unreadOf(withReadNotifications(start, items))).toEqual([]);
  });
});

describe("the rows of a list", () => {
  const start = newNotificationList({ isVisible: true, openChatKey: null });
  const activity = {
    snoozed: [item("later", "web", 5)],
    settled: [item("done", "web", 1)],
    settledCount: 1,
    visits,
    older: [],
  };
  const rowsOf = (state: NotificationListState, isFolded = false, of = activity) =>
    notificationRows(viewNotificationList(state, of, items, isFolded).rowKeys).map(
      ({ key, type }) => `${type}:${notificationShelfOf(key) ?? key}`,
    );
  const putAway = { ...start, wantsPutAway: true };

  it("shows the messages, or in their place what the user put away", () => {
    expect(rowsOf(start)).toEqual(["message:lamp", "message:paint", "message:site"]);
    expect(rowsOf(putAway)).toEqual(["shelf:snoozed", "slim:later", "shelf:settled", "slim:done"]);
  });

  it("goes back to the messages while folded and once nothing is put away", () => {
    expect(rowsOf(putAway, true)).toEqual(rowsOf(start));
    const nothing = { ...activity, snoozed: [], settled: [], settledCount: 0 };
    expect(rowsOf(putAway, false, nothing)).toEqual(rowsOf(start));
    expect(viewNotificationList(putAway, nothing, items, false).hasPutAway).toBe(false);
  });
});

describe("going on after a message", () => {
  it("opens the one below, or the one above the last", () => {
    const after = (of: ActivityItem, type: "settle" | "unsettle" = "settle") =>
      notificationAfter(of, { type }, [items, []], placeOf)?.item.key;
    expect(after(lamp)).toBe("paint");
    expect(after(site)).toBe("paint");
    // It stays in the list, or is not in it any more.
    expect(after(lamp, "unsettle")).toBeUndefined();
    expect(after(item("gone", "web", 1))).toBeUndefined();
  });

  it("leads back only while the user is still where it took them", () => {
    let opened: PlacedNotification | null = placed(paint);
    const went: string[] = [];
    const goTo = (to: PlacedNotification) => {
      opened = to;
      went.push(to.item.key);
    };
    const way = notificationWayBack(placed(lamp), placed(paint), () => opened, goTo);
    way.stay();
    expect(went).toEqual(["lamp"]);
    // They went on, so a change that failed late does not take them back.
    opened = placed(site);
    way.stay();
    expect(went).toEqual(["lamp"]);
    // They take it back themselves, and their machine refuses.
    const putBack = way.undo();
    expect(went).toEqual(["lamp", "lamp"]);
    putBack();
    expect(went).toEqual(["lamp", "lamp", "site"]);
  });
});
