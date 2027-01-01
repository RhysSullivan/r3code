import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  type EnvironmentId,
  EnvironmentId as EnvironmentIds,
  MessageId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { AgentGroupMentionRow } from "@t3tools/contracts/agentGroups";
import type { WorkDoneEntry } from "@t3tools/contracts/workDoneEntry";
import { describe, expect, it } from "vite-plus/test";

import {
  type ActivityItem,
  type ActivityProject,
  afterLeaving,
  chatChange,
  collectActivity as collect,
  hasNewMention,
  isActivityUnread,
  type LookedAtChat,
  mentionChange,
  messagesToKeep,
  rememberActivityReplies,
  notificationRepliesAtom,
  NEW_ACTIVITY_READING,
  newActivity,
  opens,
  pendingActivity,
  undoActivity,
  withOpened,
  withoutLookedAt,
  withRead,
} from "./activity.ts";
import type { ChatCard, WorkDoneFeed } from "./workDone.ts";

const environmentId: EnvironmentId = EnvironmentIds.make("server");
const time = (minute: number) => `2026-12-28T20:${String(minute).padStart(2, "0")}:00.000Z`;
const NOW = time(50);

const sent = (id: string, message: string, workDone?: string) =>
  ({
    item: {
      type: "dynamic_tool",
      id,
      toolName: "mcp__t3-code__message_user",
      status: "completed",
      output: {
        sentMessage: message,
        ...(workDone === undefined ? {} : { workDoneId: workDone }),
      },
    },
  }) as unknown as WorkDoneEntry["items"][number];

const finished = (
  project: string,
  id: string,
  minute: number,
  items: WorkDoneEntry["items"],
): WorkDoneFeed<string>["items"][number] => ({
  key: `${project}:${id}`,
  project,
  entry: {
    id,
    threadId: ThreadId.make(project),
    items,
    createdAt: time(minute),
    updatedAt: time(minute),
  },
  at: time(minute),
});

const feed = (items: WorkDoneFeed<string>["items"], hasMore = false): WorkDoneFeed<string> => ({
  items,
  hasMore,
  isLoading: false,
  waitsFor: new Set(),
  settledCount: 0,
});

type Input = Parameters<typeof collect>[0];
const collectActivity = (items: Input["feed"], now: string, more: Partial<Input> = {}) =>
  collect({
    projects: ["a", "b"].map((key) => ({ key, activity: { snoozed: [], settledCount: 0 } })),
    feed: items,
    settledFeed: null,
    pending: new Map(),
    answers: [],
    now,
    ...more,
  });

const titlesOf = ({ items }: { readonly items: ReadonlyArray<ActivityItem> }) =>
  items.map(({ project, title }) => `${project}: ${title}`);

/** The same with a title its agent wrote, and whatever else. */
const titled = (
  item: WorkDoneFeed<string>["items"][number],
  title: string,
  fields: Partial<WorkDoneEntry> = {},
): typeof item => ({
  ...item,
  entry: { ...(item.entry as WorkDoneEntry), title, ...fields },
});

describe("what the user answered on this device", () => {
  const lamp = finished("a", "lamp", 40, [sent("m1", "Print it in red?", "lamp")]);
  const site = finished("a", "site", 30, [sent("m2", "The site is up.", "site")]);
  const answer = (to: string, minute = 45, id = `reply-${to}`) => ({
    id,
    chat: "a",
    to: new Set([to]),
    at: time(minute),
  });
  const openOf = (items: Input["feed"]["items"], answers: Input["answers"]) =>
    collectActivity(feed(items), NOW, { answers }).items.map(({ message }) => message.id);

  it("leaves the list at once, each on its own", () => {
    expect(openOf([lamp, site], [answer("m1")])).toEqual(["m2"]);
    expect(openOf([lamp, site], [answer("m1"), answer("m2", 46)])).toEqual([]);
    // It is back when the message could not be sent, and other chats have nothing to do with it.
    expect(openOf([lamp, site], [])).toEqual(["m1", "m2"]);
    expect(openOf([lamp], [{ ...answer("m1"), chat: "b" }])).toEqual(["m1"]);
    const { items, settled } = collectActivity(feed([lamp]), NOW, {
      settledFeed: feed([]),
      answers: [answer("m1")],
    });
    expect([items, settled].map(({ length }) => length)).toEqual([0, 1]);
  });

  it("shows what the agent sent meanwhile, also about the same thing", () => {
    const newer = finished("a", "lamp", 46, [
      sent("m1", "Print it in red?", "lamp"),
      sent("m3", "There is no red. In blue?", "lamp"),
    ]);
    expect(openOf([newer], [answer("m1")])).toEqual(["m3"]);
  });

  it("follows its machine once that has the answer, or the user took it back out", () => {
    const reply = {
      item: { type: "user_message", id: "u1", messageId: "reply-m1" },
    } as unknown as WorkDoneEntry["items"][number];
    const problem = finished("a", "lamp", 40, [sent("m1", "Broken. Reset it?", "lamp"), reply]);
    expect(openOf([problem], [answer("m1")])).toEqual(["m1"]);
    const takenOut = { ...lamp, entry: { ...lamp.entry, unsettledAt: time(47) } };
    expect(openOf([takenOut], [answer("m1")])).toEqual(["m1"]);
  });

  it("goes by what the user did last on this device", () => {
    const item = collectActivity(feed([lamp]), NOW).items[0]!;
    const pending = (at: string) =>
      new Map([[item.id, pendingActivity(item, { type: "unsettle" }, at)]]);
    const openAfter = (at: string) =>
      collectActivity(feed([lamp]), NOW, { answers: [answer("m1")], pending: pending(at) }).items
        .length;
    expect(openAfter(time(44))).toBe(0);
    expect(openAfter(time(46))).toBe(1);
    // Also once its machine lists it no more.
    const gone = { answers: [answer("m1")], pending: pending(time(44)) };
    expect(collectActivity(feed([]), NOW, gone).items).toEqual([]);
  });
});

describe("collectActivity", () => {
  it("lists the latest word on each thing, newest first", () => {
    const collected = collectActivity(
      feed([
        finished("a", "lamp", 40, [
          sent("m1", "The lamp is printing.", "lamp"),
          sent(
            "m2",
            "The **lamp** is ready.\n\n![Before](/tmp/a.png) ![After](/tmp/b.png)",
            "lamp",
          ),
          sent("m3", "One more thing."),
        ]),
        finished("b", "site", 20, [sent("m4", "The site is up.", "site")]),
      ]),
      NOW,
    );
    expect(titlesOf(collected)).toEqual(["a: The lamp is ready", "b: The site is up"]);
    expect(collected.items[0]).toMatchObject({
      picture: { href: "/tmp/b.png" },
      message: { id: "m2" },
    });
  });
});

describe("an item that comes again", () => {
  const keyOf = (items: WorkDoneFeed<string>["items"]) =>
    collectActivity(feed(items), NOW).items[0]!.key;

  it("is another one, so that having opened the last does not count for it", () => {
    const first = sent("m1", "The lamp is ready.", "lamp");
    const early = finished("a", "lamp", 20, [first]);
    const late = finished("a", "lamp", 40, [first, sent("m2", "It broke.", "lamp")]);
    expect(keyOf([early])).not.toBe(keyOf([late]));
    // A reply to it is not new word on it.
    const replied = finished("a", "lamp", 40, [first, sent("m3", "Glad you like it.")]);
    expect(keyOf([early])).toBe(keyOf([replied]));
    const back = titled(early, "Ready", { snoozed: { until: time(30), at: time(22) } });
    expect(keyOf([early])).not.toBe(keyOf([back]));
  });
});

describe("what the user did with a message", () => {
  const lamp = finished("a", "lamp", 40, [sent("m2", "Ready.", "lamp")]);
  const withEntry = (
    item: typeof lamp,
    fields: Partial<WorkDoneEntry>,
    at = item.at,
  ): typeof lamp => ({ ...item, entry: { ...item.entry, ...fields }, at });
  const idsOf = (items: ReadonlyArray<ActivityItem>) => items.map(({ message: { id } }) => id);

  it("keeps a snoozed one apart until its time, when it is new and on top", () => {
    const snoozed = withEntry(lamp, { snoozed: { until: time(48), at: time(41) } }, time(48));
    const other = finished("b", "site", 45, [sent("m4", "The site is up.", "site")]);
    const before = collectActivity(feed([snoozed, other]), time(47));
    expect([before.items, before.snoozed].map(idsOf)).toEqual([["m4"], ["m2"]]);
    expect(before.snoozed[0]).toMatchObject({ at: time(40), until: time(48) });
    const after = collectActivity(feed([snoozed, other]), time(48));
    expect([after.items, after.snoozed].map(idsOf)).toEqual([["m2", "m4"], []]);
    expect(after.items.map(({ wokeAt }) => wokeAt)).toEqual([time(48), undefined]);
    // Read before it was snoozed, unread again now.
    expect(isActivityUnread(after.items[0]!, NEW_ACTIVITY_READING, { a: time(41) })).toBe(true);
  });

  it("lists what is settled, the latest first, once asked for", () => {
    const settled = feed([
      withEntry(lamp, { settledAt: time(46) }, time(46)),
      // Settled by its age.
      finished("b", "site", 20, [sent("m4", "The site is up.", "site")]),
    ]);
    const closed = collectActivity(feed([]), NOW);
    expect([closed.items, closed.settled].map(idsOf)).toEqual([[], []]);
    const open = collectActivity(feed([]), NOW, { settledFeed: settled });
    expect(idsOf(open.settled)).toEqual(["m2", "m4"]);
    expect(open.items).toEqual([]);
  });

  it("changes the notification alone, and nothing on a machine that cannot change it", () => {
    const [item] = collectActivity(feed([lamp]), NOW).items;
    expect(item?.targets).toEqual({ workDone: ["lamp"], responsibilities: [] });
    const old = collectActivity(feed([lamp]), NOW, {
      projects: [{ key: "a", activity: undefined }],
    });
    expect(old.items[0]?.targets).toBeNull();
  });

  it("shows a click at once, and still while the lists are being read again", () => {
    const [item] = collectActivity(feed([lamp]), NOW).items;
    const settle = new Map([[item!.id, pendingActivity(item!, { type: "settle" }, NOW)]]);
    const settled = (items: Input["feed"]) =>
      collectActivity(items, NOW, { pending: settle, settledFeed: feed([]) });
    for (const { items, settled: done } of [settled(feed([lamp])), settled(feed([]))]) {
      expect([items, done].map(idsOf)).toEqual([[], ["m2"]]);
    }
    const until = time(59);
    const snooze = new Map([[item!.id, pendingActivity(item!, { type: "snooze", until }, NOW)]]);
    expect(collectActivity(feed([lamp]), NOW, { pending: snooze })).toMatchObject({
      items: [],
      snoozed: [{ message: { id: "m2" }, until }],
    });
  });

  it("goes by what the user did last, here or on another device", () => {
    const [item] = collectActivity(feed([lamp]), NOW).items;
    const at = (minute: number) =>
      new Map([[item!.id, pendingActivity(item!, { type: "settle" }, time(minute))]]);
    const back = withEntry(lamp, { unsettledAt: time(49) }, time(49));
    const shown = (minute: number) =>
      idsOf(collectActivity(feed([back]), NOW, { pending: at(minute) }).items);
    expect(shown(48)).toEqual(["m2"]);
    expect(shown(50)).toEqual([]);
    const until = time(45);
    const over = new Map([[item!.id, pendingActivity(item!, { type: "snooze", until }, time(44))]]);
    expect(idsOf(collectActivity(feed([lamp]), NOW, { pending: over }).items)).toEqual(["m2"]);
  });

  it("lists one the user took back out on top, without making it new", () => {
    const back = withEntry(lamp, { unsettledAt: time(49) }, time(49));
    const other = finished("b", "site", 45, [sent("m4", "The site is up.", "site")]);
    const { items } = collectActivity(feed([back, other]), NOW);
    expect(idsOf(items)).toEqual(["m2", "m4"]);
    expect(items[0]?.at).toBe(time(40));
    expect(isActivityUnread(items[0]!, NEW_ACTIVITY_READING, { a: time(41) })).toBe(false);
  });

  it("puts each thing it stands for back as it was", () => {
    const [item] = collectActivity(feed([lamp]), NOW).items;
    const lampOnly = { workDone: ["lamp"], responsibilities: [] };
    const snooze = { type: "snooze", until: time(59) } as const;
    expect(undoActivity(item!, { type: "settle" })).toEqual([{ type: "restore", ...lampOnly }]);
    expect(undoActivity(item!, snooze)).toEqual([{ type: "wake", ...lampOnly }]);

    // It is snoozed in one list and still open in the other, which is being read again.
    const until = time(55);
    const snoozed = withEntry(lamp, { snoozed: { until, at: time(41) } }, until);
    const [both] = collectActivity(feed([lamp, snoozed]), NOW).items;
    expect(both?.state).toBe("active");
    expect(undoActivity(both!, { type: "settle" })).toEqual([
      { type: "restore", ...lampOnly },
      { type: "snooze", until, ...lampOnly },
    ]);

    const settledFeed = feed([withEntry(lamp, { settledAt: time(45) }, time(45))]);
    const [settled] = collectActivity(feed([]), NOW, { settledFeed }).settled;
    expect(undoActivity(settled!, { type: "unsettle" })).toEqual([{ type: "settle", ...lampOnly }]);
  });
});

describe("an answer to what the user wrote back", () => {
  const wrote = (id: string, text: string) =>
    ({
      item: { type: "user_message", id, messageId: `message-${id}`, text, status: "completed" },
    }) as unknown as WorkDoneEntry["items"][number];
  const said = (id: string, text: string) =>
    ({
      item: {
        type: "assistant_message",
        id,
        messageId: `message-${id}`,
        text,
        status: "completed",
      },
    }) as unknown as WorkDoneEntry["items"][number];
  const items = [
    sent("m1", "The gate is painted.", "gate"),
    wrote("r1", "Which red?"),
    said("a1", "Signal red, RAL 3001. Two coats."),
  ];
  const answered = (fields: Partial<WorkDoneEntry>) => {
    const item = finished("a", "gate", 40, items);
    return collectActivity(
      feed([{ ...item, entry: { ...(item.entry as WorkDoneEntry), ...fields } }]),
      NOW,
    ).items[0];
  };

  it("shows the plain message of the agent with their words, and opens there", () => {
    const answer = { itemId: TurnItemId.make("a1"), replyId: TurnItemId.make("r1") };
    expect(answered({ answer })).toMatchObject({
      title: "Signal red, RAL 3001",
      originals: [{ id: "message-r1", preview: "Which red?" }],
      reply: "Which red?",
      message: { id: "message-a1", text: "Signal red, RAL 3001. Two coats." },
      known: { messageId: "message-a1", item: { type: "assistant_message" } },
    });
  });

  it("has a line for it, with how the message begins below, which is only their agent's", () => {
    const answer = { itemId: TurnItemId.make("a1"), replyId: TurnItemId.make("r1") };
    expect(answered({ title: "The gate is signal red", answer })).toMatchObject({
      title: "The gate is signal red",
      reply: "Which red?",
      preview: "Signal red, RAL 3001. Two coats.",
    });
    const missing = answered({
      title: "It stopped before it answered you",
      answer: { ...answer, itemId: TurnItemId.make("m1"), isMissing: true },
    });
    expect(missing).toMatchObject({
      title: "It stopped before it answered you",
      reply: "Which red?",
      message: { id: "m1" },
    });
    expect(missing).not.toHaveProperty("preview");
  });
});

describe("a group chat with a mention of the user", () => {
  const group = "server:group-lamp";
  const mention = (
    minute: number,
    fields: Partial<AgentGroupMentionRow> = {},
  ): WorkDoneFeed<string>["items"][number] => ({
    key: "groups:server:group-lamp",
    project: "groups:server",
    entry: {
      id: "group-lamp",
      environmentId,
      threadId: ThreadId.make("group-lamp"),
      name: "Lamp for the shelf",
      private: true,
      postId: MessageId.make("p3"),
      by: { threadId: ThreadId.make("printer"), handle: "printer" },
      text: "@user, the base needs 2 mm more. OK?",
      openAt: MessageId.make("p1"),
      openText: "@user **which** lamp?",
      updatedAt: time(minute),
      ...fields,
    },
    at: time(minute),
  });
  const lamp = finished("a", "lamp", 40, [sent("m2", "Ready.", "lamp")]);

  it("is a row among the others, and opens where its machine says", () => {
    const { items } = collectActivity(feed([mention(45), lamp]), NOW);
    expect(titlesOf({ items })).toEqual([`${group}: The base needs 2 mm more`, "a: Ready"]);
    const [row] = items;
    expect(row).toMatchObject({
      group: { name: "Lamp for the shelf", chatRef: { environmentId, threadId: "group-lamp" } },
      // Quoting the newest would answer another agent than the one on screen.
      message: { id: "p1", text: "@user which lamp?" },
      state: "active",
    });
    // An older machine does not say what the first one says, so the reply quotes nothing wrong.
    const { openText: _, ...older } = mention(45).entry as AgentGroupMentionRow;
    const [unquoted] = collectActivity(
      feed([{ ...mention(45), entry: { ...older, id: "group-lamp", environmentId } }]),
      NOW,
    ).items;
    expect(unquoted?.message).toEqual({ id: "p1", text: "" });
  });

  it("shows what the user wrote there when it answers that", () => {
    const answers = { postId: MessageId.make("r1"), text: "Which screws?" };
    const activity = collectActivity(feed([mention(45, { answers })]), NOW);
    const registry = AtomRegistry.make();
    rememberActivityReplies(registry, activity, []);
    const shown = registry.get(notificationRepliesAtom(group));
    // The list opens at p1, but it is p3 that answers the user.
    expect(shown.get("p3")).toEqual([{ id: "r1", preview: "Which screws?" }]);
    expect(shown.has("p1")).toBe(false);
    expect(registry.get(notificationRepliesAtom("another:group-lamp")).size).toBe(0);
    registry.dispose();
    expect(activity.items[0]).toMatchObject({
      title: "The base needs 2 mm more",
      reply: "Which screws?",
    });
  });

  it("is new and unread until the user was in the group", () => {
    const { items } = collectActivity(feed([mention(45)]), NOW);
    const isUnread = (visits: Record<string, string>) =>
      isActivityUnread(items[0]!, NEW_ACTIVITY_READING, visits);
    expect([isUnread({ a: NOW }), isUnread({ [group]: time(46) })]).toEqual([true, false]);
    expect(hasNewMention(items, {}, "")).toBe(true);
    expect(hasNewMention(items, {}, time(46))).toBe(false);
    expect(hasNewMention(items, { [group]: time(46) }, "")).toBe(false);
  });

  it("keeps a click on one thing to its row, and newer word on that in the same one", () => {
    const rowsAfter = (now: WorkDoneFeed<string>, until: string) => {
      const [row] = collectActivity(feed([mention(45)]), NOW).items;
      const pending = new Map([[row!.id, pendingActivity(row!, { type: "snooze", until }, NOW)]]);
      const { items, snoozed } = collectActivity(now, NOW, { pending });
      return [items, snoozed].map((rows) => rows.map(({ group: shown }) => shown?.postId));
    };
    const until = time(59);
    const other = mention(49, { postId: MessageId.make("p4") });
    const newer = mention(49, { postId: MessageId.make("p4"), about: MessageId.make("p3") });
    expect(rowsAfter(feed([mention(45)]), until)).toEqual([[], ["p3"]]);
    expect(rowsAfter(feed([mention(45), other]), until)).toEqual([["p4"], ["p3"]]);
    expect(rowsAfter(feed([newer]), until)).toEqual([["p4"], []]);
  });

  it("is snoozed and settled as itself, by the mention it shows", () => {
    const until = time(55);
    const { snoozed } = collectActivity(
      feed([mention(45, { snoozed: { until, at: time(46) } })]),
      NOW,
    );
    expect(snoozed).toMatchObject([{ project: group, until }]);
    const settled = collectActivity(feed([]), NOW, {
      settledFeed: feed([mention(45, { settledAt: time(47) })]),
    }).settled;
    expect(settled).toMatchObject([{ project: group, settledAt: time(45) }]);
    const { postId } = settled[0]!.group!;
    const [undo] = undoActivity(snoozed[0]!, { type: "settle" });
    expect(mentionChange(undo, postId)).toEqual({ type: "snooze", until, postId: "p3" });
    expect(mentionChange({ type: "settle", workDone: [], responsibilities: [] }, postId)).toEqual({
      type: "settle",
      postId: "p3",
    });
  });
});

describe("an ordinary chat with something for the user", () => {
  const at = { environmentId, name: "Tax return", threadId: ThreadId.make("tax") };
  const { entry } = finished("tax", "w1", 40, [sent("m1", "Please sign the form.", "w1")]);
  const asked: WorkDoneFeed<string>["items"][number] = {
    key: "chats:server:w1",
    project: "chats:server",
    entry: { ...(entry as WorkDoneEntry), ...at, waits: true },
    at: time(40),
  };
  const card: WorkDoneFeed<string>["items"][number] = {
    key: "chats:server:card",
    project: "chats:server",
    entry: {
      ...at,
      id: "card",
      requestId: RuntimeRequestId.make("card"),
      itemId: null,
      kind: "approval",
      text: "Send it?",
      updatedAt: time(45),
    },
    at: time(45),
  };

  it("has a row for each message and card, and changes only what the user sees of a card", () => {
    const { items } = collectActivity(feed([card, asked]), NOW);
    expect(items).toMatchObject([
      { project: "server:tax", card: "approval", title: "Send it?" },
      { project: "server:tax", message: { id: "m1" } },
    ]);
    const settle = { type: "settle", workDone: ["w1"], responsibilities: [] } as const;
    expect(items.map(({ chat, targets }) => [chatChange(settle, chat!), targets !== null])).toEqual(
      [
        [{ type: "settle", sent: [], cards: ["card"] }, true],
        [{ type: "settle", sent: ["w1"], cards: [] }, true],
      ],
    );
    expect(items.map((item) => opens(item).type)).toEqual(["chat", "message"]);
    // There is nothing of a card to read ahead.
    expect(messagesToKeep(items, [])).toMatchObject([{ messageId: "m1" }]);
  });

  it("has a row for what waits without a card, which leads to the run of a workflow", () => {
    const wait = (id: string, fields: Partial<ChatCard>, minute: number) => ({
      ...card,
      entry: { ...(card.entry as ChatCard), id, requestId: RuntimeRequestId.make(id), ...fields },
      at: time(minute),
    });
    const { items } = collectActivity(
      feed([
        wait("action", { kind: "action", text: "Sign in to the shop" }, 45),
        wait("blocked", { kind: "blocked", text: "" }, 44),
        wait(
          "asks",
          {
            kind: "workflow",
            title: "Publish it today?",
            name: "Publish the video",
            threadId: ThreadId.make("workflow:run-1"),
            run: { id: "run-1", title: "Publish the video" },
          },
          43,
        ),
      ]),
      NOW,
    );
    expect(items).toMatchObject([
      { card: "action", title: "Sign in to the shop", project: "server:tax" },
      { card: "blocked", title: "", project: "server:tax" },
      {
        card: "workflow",
        title: "Publish it today?",
        isTitled: true,
        run: { environmentId: "server", id: "run-1" },
        chat: { name: "Publish the video", cards: ["asks"] },
      },
    ]);
    // Only the workflow has no chat to open, and no card is answered by a quote.
    expect(items.map(opens)).toEqual([
      { type: "chat" },
      { type: "chat" },
      { type: "run", run: { environmentId: "server", id: "run-1" } },
    ]);
    expect(messagesToKeep(items, [])).toEqual([]);
  });

  it("has no row for what comes while the user looks at the chat, until they leave", () => {
    const rowsOf = (all: WorkDoneFeed<string>) => collectActivity(all, NOW).items;
    const both = rowsOf(feed([card, asked]));
    const look = (
      items: ReadonlyArray<ActivityItem>,
      key: string | null,
      before: LookedAtChat | null,
    ) => {
      const { items: shown, chat } = withoutLookedAt(items, key, before, () => time(42));
      return { shown: shown.map(({ id }) => id), chat };
    };
    const first = look(rowsOf(feed([asked])), "server:tax", null);
    expect(first.shown).toEqual(["server:tax:m1"]);
    const later = look(both, "server:tax", first.chat);
    expect(later).toEqual(first);
    expect(look(both, "server:tax", later.chat).chat).toBe(later.chat);
    expect(look(both, "server:other", later.chat).shown).toHaveLength(2);
    expect(look(both, null, later.chat)).toMatchObject({ shown: { length: 2 }, chat: null });
    // Newer word on what has a row takes its place.
    const newer = both.map((item) => (item.card ? item : { ...item, id: "m2", at: time(44) }));
    expect(look(newer, "server:tax", first.chat).shown).toEqual(["m2"]);
  });
});

describe("afterLeaving", () => {
  const ids = (list: string) => list.split("");
  const next = (shown: string, order: string, id: string) =>
    afterLeaving(
      ids(shown).map((other) => ({ id: other }) as ActivityItem),
      ids(order),
      id,
    )?.id ?? null;

  it("is the one below as the user saw them, or else the one above", () => {
    expect(next("abc", "abc", "b")).toBe("c");
    expect(next("abc", "abc", "c")).toBe("b");
    expect(next("a", "a", "a")).toBeNull();
    // It is off the list already, one below went too, and another came in on top.
    expect(next("nad", "abcd", "b")).toBe("d");
    expect(next("na", "abcd", "b")).toBe("a");
    expect(next("n", "ab", "b")).toBe("n");
  });
});

describe("newActivity", () => {
  const project = (
    fields: Partial<Pick<ActivityProject, "workDone" | "activity">>,
  ): ActivityProject => ({
    key: "a",
    name: "A",
    slug: "a",
    chatRef: { environmentId, threadId: ThreadId.make("a") },
    workDone: undefined,
    activity: undefined,
    ...fields,
  });
  const isNew = (of: ActivityProject, visitedAt?: string) =>
    newActivity([of], visitedAt === undefined ? {} : { a: visitedAt }, NOW).length > 0;
  const done = (latest: number, seen?: number) =>
    project({
      workDone: {
        count: 1,
        latestAt: time(latest),
        ...(seen === undefined ? {} : { seenAt: time(seen) }),
      },
    });

  it("marks what came after the user last looked, in Activity or in the chat", () => {
    expect(isNew(done(30))).toBe(true);
    expect(isNew(done(30, 29))).toBe(true);
    expect(isNew(done(30, 30))).toBe(false);
    expect(isNew(done(30), time(31))).toBe(false);
    expect(isNew(project({}))).toBe(false);
  });
});

describe("newActivity after a snooze", () => {
  it("marks what comes back at its time", () => {
    const of: ActivityProject = {
      key: "a",
      name: "A",
      slug: "a",
      chatRef: { environmentId, threadId: ThreadId.make("a") },
      workDone: { count: 1, latestAt: "", seenAt: time(40) },
      activity: { snoozed: [time(45)], settledCount: 0 },
    };
    expect(newActivity([of], {}, time(44))).toEqual([]);
    expect(newActivity([of], {}, time(45))).toMatchObject([{ seenAt: time(45) }]);
  });
});

describe("isActivityUnread", () => {
  const item = (key: string, minute: number, project = "a") => ({ key, project, at: time(minute) });
  const [first, second, other] = [item("1", 10), item("2", 20), item("3", 20, "b")];

  it("counts a message as read once the user was in its chat, on any device", () => {
    expect(isActivityUnread(first, NEW_ACTIVITY_READING, {})).toBe(true);
    expect(isActivityUnread(first, NEW_ACTIVITY_READING, { a: time(9) })).toBe(true);
    expect(isActivityUnread(first, NEW_ACTIVITY_READING, { a: time(10) })).toBe(false);
  });

  it("keeps the others of a chat marked while the user goes through them", () => {
    const reading = withOpened(NEW_ACTIVITY_READING, second, { a: time(5) }, time(30));
    // Opening the chat is a visit to all of it.
    const visits = { a: time(30), b: time(5) };
    expect(isActivityUnread(second, reading, visits)).toBe(false);
    expect(isActivityUnread(first, reading, visits)).toBe(true);
    expect(isActivityUnread(other, reading, visits)).toBe(true);
    expect(isActivityUnread(first, withOpened(reading, first, visits, time(31)), visits)).toBe(
      false,
    );
    // What comes in after that is read as anywhere else.
    expect(isActivityUnread(item("4", 40), reading, visits)).toBe(true);
    expect(isActivityUnread(item("4", 40), reading, { a: time(41) })).toBe(false);
  });

  it("clears every mark at once", () => {
    const reading = withRead(NEW_ACTIVITY_READING, [first, second, other]);
    expect([first, second, other].some((each) => isActivityUnread(each, reading, {}))).toBe(false);
  });
});
