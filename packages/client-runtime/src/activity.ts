import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { answerLink, sameOrigins, type AnswerLink } from "./messageReply.ts";
import type { ActivityChange, ActivityOverview } from "@t3tools/contracts/activityChange";
import type { AgentGroupMentionChange } from "@t3tools/contracts/agentGroups";
import { type EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ChatNotificationChange } from "@t3tools/contracts/chatNotification";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { needOfCard, type NotificationNeed } from "@t3tools/contracts/notificationNeed";
import type { WorkDoneOverview } from "@t3tools/contracts/workDone";
import type { WorkDoneEntry } from "@t3tools/contracts/workDoneEntry";
import { wordsBesideQuotes } from "@t3tools/shared/assistantCitations";
import { type MarkdownMedia, markdownMedia } from "@t3tools/shared/markdownMediaRows";
import { plainMarkdown } from "@t3tools/shared/messageSubject";
import { titleFromText } from "@t3tools/shared/notificationTitle";
import { sentMessageExtrasFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { scopedThreadKey } from "./environment/scoped.ts";
import type { OpenedMessage } from "./messageOpenings.ts";
import { responsibilityClockAtom, responsibilityCopy } from "./responsibilities.ts";
import type { MessageToKeep } from "./state/messageOpeningKeeper.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import type { ThreadAnswer } from "./state/threadAnswers.ts";
import {
  topicProjectIcon,
  type TopicProjectIcon,
  topicProjectMainChatRef,
} from "./topicProjects.ts";
import type { TopicProjectArrangement } from "./topicProjectTree.ts";
import {
  type ChatCard,
  type GroupMention,
  isChatCard,
  isGroupMention,
  isPlaced,
  type PlacedEntry,
  type WorkDoneFeed,
} from "./workDone.ts";

/** Who a message is from: a project, or a group chat of agents. */
export interface ActivityPlace {
  readonly key: string;
  readonly name: string;
  /** A project's, null while it has none. Absent for a chat that is no project. */
  readonly icon?: TopicProjectIcon;
  /** The chat its messages are in: a project's main chat, or the group itself. */
  readonly chatRef: ScopedThreadRef;
}

/** What Activity knows of a project before its messages are read. */
export interface ActivityProject extends ActivityPlace {
  readonly slug: string;
  readonly workDone: WorkDoneOverview | undefined;
  /** What of it is out of the way. Undefined when its machine cannot snooze or settle a message. */
  readonly activity: ActivityOverview | undefined;
}

/** Every project with a main chat, from every machine. */
export const activityProjects = (
  { projects }: Pick<TopicProjectArrangement, "projects">,
  threadsById: Parameters<typeof topicProjectMainChatRef>[1],
): ReadonlyArray<ActivityProject> =>
  projects.flatMap((project) => {
    const chatRef = topicProjectMainChatRef(project, threadsById);
    if (chatRef === null) return [];
    const { slug, workDone, activity } = responsibilityCopy(project, chatRef).project;
    return [
      {
        key: scopedThreadKey(chatRef),
        name: project.name,
        icon: topicProjectIcon(project),
        slug,
        chatRef,
        workDone,
        activity,
      },
    ];
  });

type OneOrMore<Value> = readonly [Value, ...Value[]];

const mapEach = <Value, Result>(
  [first, ...rest]: OneOrMore<Value>,
  change: (value: Value) => Result,
): OneOrMore<Result> => [change(first), ...rest.map(change)];

export type ActivityState = "active" | "snoozed" | "settled";

/** What snoozing or settling a message changes on its machine. */
export type ActivityTargets = Pick<ActivityChange, "workDone" | "responsibilities">;

/** The time, which moves on when the next snoozed message comes back. */
export const activityClockAtom = (
  projects: ReadonlyArray<ActivityProject>,
  placed: ReadonlyArray<PlacedEntry>,
) =>
  responsibilityClockAtom([
    ...projects.flatMap(({ activity }) =>
      (activity?.snoozed ?? []).map((until) => ({ snoozed: { until, at: until } })),
    ),
    ...placed,
  ]);

/** Those among what was read that bring their own chat along. */
export const placedIn = ({ items }: WorkDoneFeed<string>): ReadonlyArray<PlacedEntry> =>
  items.flatMap(({ entry }) => (isPlaced(entry) ? [entry] : []));

export const placeOfEntry = ({ environmentId, threadId, name }: PlacedEntry): ActivityPlace => {
  const chatRef = { environmentId, threadId };
  return { key: scopedThreadKey(chatRef), name, chatRef };
};

/**
 * One message to the user: what a project's captain or the agent of a chat sent them, what an agent
 * wrote to them in a group chat, or what T3 Code itself has waiting for them.
 */
export interface ActivityItem {
  /** The message, whatever becomes of it. */
  readonly id: string;
  /** Of this message: newer word on the same work, or one that comes back, has its own. */
  readonly key: string;
  /** What it is the latest word on, which newer word keeps. */
  readonly thing: string;
  /** The key of its project, or of its chat. */
  readonly project: string;
  /** Set for what an agent wrote to the user in a group chat. */
  readonly group?: (ActivityPlace & { readonly postId: MessageId }) | undefined;
  /** Set for an ordinary chat: what its agent sent, or a card that is answered there alone. */
  readonly chat?: (ActivityPlace & Pick<ChatNotificationChange, "sent" | "cards">) | undefined;
  /** What waits here, when it is no message. A row that has no words of its own says that. */
  readonly card?: ChatCard["kind"] | undefined;
  /** What the user has to do before it goes on. Absent for news. */
  readonly needs?: NotificationNeed | undefined;
  /** The run of a workflow that waits. It has no chat, so a click opens the run. */
  readonly run?: { readonly environmentId: EnvironmentId; readonly id: string } | undefined;
  readonly at: string;
  /** What happened or what is needed, in one line. */
  readonly title: string;
  /** Its agent wrote the title. Others are taken from the message. */
  readonly isTitled: boolean;
  /** What the user wrote that it answers. Without it the agent began: a mention, not a reply. */
  readonly reply?: string | undefined;
  /** The user messages the server matched to this answer, even across turns. */
  readonly originals?: readonly AnswerLink[] | undefined;
  /** How the message begins, where the title is more than that. */
  readonly preview?: string | undefined;
  readonly picture: MarkdownMedia | null;
  /** It has a chart or another live page. */
  readonly hasPage: boolean;
  /** What a click opens and a reply quotes. */
  readonly message: { readonly id: MessageId; readonly text: string };
  readonly state: ActivityState;
  /** When a snoozed one comes back. */
  readonly until: string | null;
  /** Until when it was snoozed, once it is back for no other reason. */
  readonly wokeAt?: string | undefined;
  readonly settledAt: string | null;
  /** When the user last took it back out, snoozed or settled it, as its machine has it. */
  readonly changedAt: string;
  /** Where it stands in the list, which is higher than its time once the user took it back out. */
  readonly listedAt: string;
  /** Null when its machine cannot snooze or settle it. */
  readonly targets: ActivityTargets | null;
  /** Each thing it stands for, as it is, because the user can have snoozed only one of them. */
  readonly parts: OneOrMore<Pick<ActivityItem, "state" | "until"> & ActivityTargets>;
  /** What its chat shows of it until it has loaded. */
  readonly known: OpenedMessage;
  /** What the user wrote back that its machine has taken into account. */
  readonly replies?: ReadonlyArray<string>;
}

const PREVIEW_CHARS = 280;

const previewOf = (markdown: string) => {
  const [words = ""] = markdown.split("![");
  const text = plainMarkdown(words.trim() === "" ? markdown : words)
    .replace(/\s+/gu, " ")
    .trim();
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS).trimEnd()}…` : text;
};

/** Of a before and an after, the after: what is there now. */
const pictureOf = (markdown: string): MarkdownMedia | null => {
  const [first, ...rest] = markdownMedia(markdown);
  if (first === undefined) return null;
  const between = (media: MarkdownMedia) => markdown.slice(first.offset, media.offset);
  return rest.findLast((media) => !between(media).includes("\n")) ?? first;
};

const later = (left: string, right: string) => (left > right ? left : right);

type Handled = Pick<WorkDoneEntry, "settledAt" | "snoozed" | "unsettledAt">;

const changedAtOf = ({ settledAt = "", snoozed, unsettledAt = "" }: Handled) =>
  later(later(settledAt, snoozed?.at ?? ""), unsettledAt);

const stateOf = (
  { settledAt, snoozed }: Handled,
  now: string,
): Pick<ActivityItem, "state" | "until" | "settledAt"> =>
  settledAt !== undefined
    ? { state: "settled", until: null, settledAt }
    : snoozed !== undefined && snoozed.until > now
      ? { state: "snoozed", until: snoozed.until, settledAt: null }
      : { state: "active", until: null, settledAt: null };

/** Without it, one from hours ago that comes back looks new, or like one they were done with. */
const wokeOf = (
  updatedAt: string,
  { state }: Pick<ActivityItem, "state">,
  { snoozed }: Handled,
): Pick<ActivityItem, "wokeAt"> =>
  state === "active" && snoozed !== undefined && snoozed.until > updatedAt
    ? { wokeAt: snoozed.until }
    : {};

/** On one line, and absent when the user sent nothing but a picture. */
const replyOf = (words: string): Pick<ActivityItem, "reply"> => {
  const reply = previewOf(words);
  return reply === "" ? {} : { reply };
};

const startOf = (title: string | undefined, text: string): Pick<ActivityItem, "preview"> => {
  const preview = previewOf(text);
  return title === undefined || preview === "" || preview.startsWith(title) ? {} : { preview };
};

/** Everything in Activity is for the user, so the mention itself says nothing. */
const LEADING_MENTION = /^\s*@user(?![\w-])[\s,:;.!?…–—-]*/iu;

function mentionOf(mention: GroupMention, now: string): ActivityItem {
  const place = placeOfEntry(mention);
  const { postId, title, text, openAt, openText = openAt === postId ? text : "" } = mention;
  const state = stateOf(mention, now);
  const none = { workDone: [], responsibilities: [] };
  const at = later(
    mention.updatedAt,
    state.state === "active" ? (mention.snoozed?.until ?? "") : "",
  );
  return {
    id: `${place.key}:${postId}`,
    key: [place.key, postId, mention.snoozed?.until].filter(Boolean).join(":"),
    thing: `${place.key}:${mention.about ?? postId}`,
    project: place.key,
    group: { ...place, postId },
    at,
    changedAt: changedAtOf(mention),
    listedAt: later(at, mention.unsettledAt ?? ""),
    title:
      title ??
      titleFromText(
        text.replace(LEADING_MENTION, "").replace(/^\p{Ll}/u, (first) => first.toUpperCase()),
      ),
    isTitled: title !== undefined,
    ...(mention.needs === undefined ? {} : { needs: mention.needs }),
    ...(mention.answers === undefined ? {} : replyOf(mention.answers.text)),
    ...(mention.answers && !mention.answers.isMissing
      ? { originals: [answerLink({ id: mention.answers.postId, text: mention.answers.text })] }
      : {}),
    ...(mention.answers?.isMissing === true
      ? {}
      : startOf(title, text.replace(LEADING_MENTION, ""))),
    picture: pictureOf(text),
    hasPage: false,
    message: { id: openAt, text: previewOf(openText) },
    known: { messageId: openAt, text: openText, at },
    ...state,
    ...wokeOf(mention.updatedAt, state, mention),
    targets: none,
    parts: [{ ...none, state: state.state, until: state.until }],
  };
}

/** The same change of a group chat's row, naming the mention it shows. */
export const mentionChange = (change: ActivityChange, postId: MessageId): AgentGroupMentionChange =>
  change.type === "snooze"
    ? { type: "snooze", until: change.until, postId }
    : { type: change.type, postId };

/** The same change of an ordinary chat's row. What waits there is only ever answered there. */
export const chatChange = (
  change: ActivityChange,
  { sent, cards }: NonNullable<ActivityItem["chat"]>,
): ChatNotificationChange =>
  change.type === "snooze"
    ? { type: "snooze", until: change.until, sent, cards }
    : { type: change.type, sent, cards };

function cardOf(card: ChatCard, now: string): ActivityItem {
  const place = placeOfEntry(card);
  const state = stateOf(card, now);
  const none = { workDone: [], responsibilities: [] };
  const at = later(card.updatedAt, state.state === "active" ? (card.snoozed?.until ?? "") : "");
  const messageId = MessageId.make(card.itemId ?? card.requestId);
  return {
    id: `${place.key}:${card.requestId}`,
    key: [place.key, card.requestId, card.snoozed?.until].filter(Boolean).join(":"),
    thing: card.requestId,
    project: place.key,
    chat: { ...place, sent: [], cards: [card.requestId] },
    card: card.kind,
    needs: needOfCard(card),
    ...(card.run === undefined
      ? {}
      : { run: { environmentId: card.environmentId, id: card.run.id } }),
    at,
    changedAt: changedAtOf(card),
    listedAt: later(at, card.unsettledAt ?? ""),
    title: card.title ?? titleFromText(card.text),
    isTitled: card.title !== undefined,
    picture: null,
    hasPage: false,
    // It has its own buttons, so there is nothing to quote.
    message: { id: messageId, text: "" },
    known: { messageId, text: "", at },
    ...state,
    ...wokeOf(card.updatedAt, state, card),
    targets: none,
    parts: [{ ...none, state: state.state, until: state.until }],
  };
}

/** The latest word on a piece of finished work. What came before it is in the chat. */
function newsOf(item: WorkDoneFeed<string>["items"][number], now: string): ActivityItem | null {
  const { entry } = item;
  if (isGroupMention(entry)) return mentionOf(entry, now);
  if (isChatCard(entry)) return cardOf(entry, now);
  const place = isPlaced(entry) ? placeOfEntry(entry) : undefined;
  const sent = messageOf(entry, item.key, place?.key ?? item.project, now);
  return sent !== null && place !== undefined
    ? { ...sent, chat: { ...place, sent: [entry.id], cards: [] } }
    : sent;
}

/** The latest news of an entry, by the id its chat has it under. */
function latestNews({ items, answer }: WorkDoneEntry) {
  const item = items.findLast(({ item }) =>
    answer === undefined
      ? item.type === "dynamic_tool" && sentMessageExtrasFromToolItem(item).workDoneId !== undefined
      : item.id === answer.itemId,
  )?.item;
  switch (item?.type) {
    case "dynamic_tool": {
      const text = sentMessageFromToolItem(item);
      return text === undefined ? undefined : { item, id: MessageId.make(item.id), text };
    }
    case "assistant_message":
      return { item, id: item.messageId, text: item.text };
    default:
      return undefined;
  }
}

/** What the user wrote that the latest news answers. */
function answeredReply({
  items,
  answer,
}: WorkDoneEntry): Pick<ActivityItem, "reply" | "originals"> {
  const reply = items.find(({ item }) => item.id === answer?.replyId)?.item;
  if (reply?.type !== "user_message") return {};
  return {
    ...replyOf(wordsBesideQuotes(reply.text)),
    ...(answer?.isMissing ? {} : { originals: [answerLink({ ...reply, id: reply.messageId })] }),
  };
}

function messageOf(
  entry: WorkDoneEntry,
  key: string,
  project: string,
  now: string,
): ActivityItem | null {
  const news = latestNews(entry);
  if (news === undefined) return null;
  const { item: sent, id, text } = news;
  const state = stateOf(entry, now);
  const targets = { workDone: [entry.id], responsibilities: [] };
  // One that was snoozed is new again when it comes back.
  const at = later(entry.updatedAt, state.state === "active" ? (entry.snoozed?.until ?? "") : "");
  return {
    id: `${project}:${id}`,
    key: [key, id, entry.snoozed?.until].filter(Boolean).join(":"),
    thing: key,
    project,
    at,
    changedAt: changedAtOf(entry),
    listedAt: later(at, entry.unsettledAt ?? ""),
    title: entry.title ?? titleFromText(text),
    isTitled: entry.title !== undefined,
    ...answeredReply(entry),
    ...(entry.needs === undefined ? {} : { needs: entry.needs }),
    ...(entry.answer?.isMissing === true ? {} : startOf(entry.title, text)),
    picture: pictureOf(text),
    hasPage:
      sent.type === "dynamic_tool" && sentMessageExtrasFromToolItem(sent).htmlRender !== undefined,
    message: { id, text: previewOf(text) },
    known: {
      messageId: id,
      text,
      at: sent.completedAt ? DateTime.formatIso(sent.completedAt) : entry.updatedAt,
      item: sent,
    },
    ...state,
    ...wokeOf(entry.updatedAt, state, entry),
    targets,
    parts: [{ ...targets, state: state.state, until: state.until }],
    replies: entry.items.flatMap(({ item }) =>
      item.type === "user_message" ? [item.messageId] : [],
    ),
  };
}

const STATE_ORDER = ["active", "snoozed", "settled"] as const;

/** A message can be in two lists while they are read again. It shows once, as long as it is open. */
function together(left: ActivityItem, right: ActivityItem): ActivityItem {
  const [shown, other] =
    STATE_ORDER.indexOf(left.state) <= STATE_ORDER.indexOf(right.state)
      ? [left, right]
      : [right, left];
  return {
    ...shown,
    ...(other.originals
      ? {
          originals: [
            ...new Map(
              [...(shown.originals ?? []), ...other.originals].map((link) => [link.id, link]),
            ).values(),
          ],
        }
      : {}),
    at: later(left.at, right.at),
    changedAt: later(left.changedAt, right.changedAt),
    listedAt: later(left.listedAt, right.listedAt),
    parts: [...shown.parts, ...other.parts],
    targets:
      shown.targets && other.targets
        ? {
            workDone: [...new Set([...shown.targets.workDone, ...other.targets.workDone])],
            responsibilities: [],
          }
        : null,
  };
}

/** What the user just did with a message, which shows before its machine has it. */
export interface PendingActivity extends Pick<ActivityItem, "state" | "until" | "settledAt"> {
  readonly item: ActivityItem;
  /** When they did it. */
  readonly at: string;
}

export type ActivityAction =
  | { readonly type: "settle" | "unsettle" | "wake" }
  | { readonly type: "snooze"; readonly until: string };

export const pendingActivity = (
  item: ActivityItem,
  action: ActivityAction,
  now: string,
): PendingActivity =>
  action.type === "snooze"
    ? { item, at: now, state: "snoozed", until: action.until, settledAt: null }
    : action.type === "settle"
      ? { item, at: now, state: "settled", until: null, settledAt: now }
      : { item, at: now, state: "active", until: null, settledAt: null };

/** What puts a message back as it was before the user snoozed or settled it, part by part. */
export const undoActivity = (
  { parts }: Pick<ActivityItem, "parts">,
  action: ActivityAction,
): OneOrMore<ActivityChange> =>
  mapEach(parts, ({ state, until, ...targets }) =>
    state === "settled"
      ? { type: "settle", ...targets }
      : until !== null
        ? { type: "snooze", until, ...targets }
        : { type: action.type === "snooze" ? "wake" : "restore", ...targets },
  );

/**
 * Whether the user answered it on this device, and its machine does not know yet. What it says once
 * it does counts: a problem that is not fixed stays, for one.
 */
const isAnsweredBy = (
  { project, group, card, thing, message, changedAt, replies = [] }: ActivityItem,
  { id, chat, to, at }: ThreadAnswer,
) =>
  chat === project &&
  to.has(group?.postId ?? (card === undefined ? message.id : thing)) &&
  changedAt <= at &&
  !replies.includes(id);

export interface Activity {
  /** Newest first. */
  readonly items: ReadonlyArray<ActivityItem>;
  /** The one that comes back soonest first. */
  readonly snoozed: ReadonlyArray<ActivityItem>;
  /** The one settled last first, as far as they were asked for. */
  readonly settled: ReadonlyArray<ActivityItem>;
  readonly hasMore: boolean;
  readonly isLoading: boolean;
}

/**
 * Every message to the user: the latest word on each thing an agent told or asked them, in
 * whatever chat, and whatever of T3 Code itself waits for them.
 */
export function collectActivity(input: {
  readonly projects: ReadonlyArray<Pick<ActivityProject, "key" | "activity">>;
  /** What is open or snoozed. From a machine that settles nothing, everything. */
  readonly feed: WorkDoneFeed<string>;
  /** Null while nobody looks at what is settled. */
  readonly settledFeed: WorkDoneFeed<string> | null;
  readonly pending: ReadonlyMap<string, PendingActivity>;
  /** What the user answered on this device, sent or still waiting to be. */
  readonly answers: ReadonlyArray<ThreadAnswer>;
  readonly now: string;
}): Activity {
  const { feed, settledFeed, now } = input;
  const canChange = new Set(
    input.projects.flatMap(({ key, activity }) => (activity === undefined ? [] : [key])),
  );
  const messages = new Map<string, ActivityItem>();
  const add = (item: ActivityItem | null) => {
    if (item === null) return;
    const known = messages.get(item.id);
    const own =
      (item.group ?? item.chat) !== undefined || canChange.has(item.project)
        ? item
        : { ...item, targets: null };
    messages.set(item.id, known === undefined ? own : together(known, own));
  };
  for (const item of feed.items) add(newsOf(item, now));
  // Older news is settled by its age alone.
  for (const item of settledFeed?.items ?? []) {
    const news = newsOf(item, now);
    const settled = { state: "settled", until: null } as const;
    add(
      news && {
        ...news,
        ...settled,
        settledAt: item.at,
        parts: mapEach(news.parts, (part) => ({ ...part, ...settled })),
      },
    );
  }
  const groupRows = new Map(
    [...messages.values()].flatMap(({ group, thing, id }) => (group ? [[thing, id]] : [])),
  );
  /** The last thing they answered it with. */
  const answerTo = (item: ActivityItem) =>
    input.answers
      .filter((one) => isAnsweredBy(item, one))
      .reduce((latest, { at }) => later(latest, at), "");
  for (const [id, item] of messages) {
    if (item.state === "settled") continue;
    const settledAt = answerTo(item);
    if (settledAt === "") continue;
    messages.set(id, { ...item, state: "settled", until: null, settledAt });
  }
  for (const [id, { item, at, ...state }] of input.pending) {
    // They did something else with it since, on another device.
    if ((messages.get(id)?.changedAt ?? "") > at) continue;
    if (answerTo(messages.get(id) ?? item) > at) continue;
    // A snooze that is over is what the lists say again.
    if (state.until !== null && state.until <= now) continue;
    // Its row shows newer word by now.
    if (item.group && (groupRows.get(item.thing) ?? id) !== id) continue;
    messages.set(id, { ...(messages.get(id) ?? item), ...state });
  }
  const all = [...messages.values()];
  const inState = (state: ActivityState) => all.filter((item) => item.state === state);
  // Older news still has to come in between, so what is older than it waits.
  const reached = feed.hasMore ? (feed.items.at(-1)?.at ?? "") : "";
  const settledReached = settledFeed?.hasMore ? (settledFeed.items.at(-1)?.at ?? "") : "";
  const settledAt = (item: ActivityItem) => item.settledAt ?? item.at;
  return {
    items: inState("active")
      .filter(({ listedAt }) => listedAt >= reached)
      .sort((left, right) => right.listedAt.localeCompare(left.listedAt)),
    snoozed: inState("snoozed").sort((left, right) =>
      (left.until ?? "").localeCompare(right.until ?? ""),
    ),
    settled:
      settledFeed === null
        ? []
        : inState("settled")
            .filter((item) => settledAt(item) >= settledReached)
            .sort((left, right) => settledAt(right).localeCompare(settledAt(left))),
    hasMore: feed.hasMore,
    isLoading: feed.isLoading,
  };
}

/**
 * The list with what waits for the user on top, the newest first, however far down it stands among
 * the news. `whole` is the feed of the same sources with what the list has not come to yet.
 */
export function waitingFirst(
  { items, ...activity }: Activity,
  whole: WorkDoneFeed<string>,
  input: Omit<Parameters<typeof collectActivity>[0], "feed" | "settledFeed">,
): Activity {
  const listed = new Set(items.map(({ id }) => id));
  const further = activity.hasMore
    ? collectActivity({ ...input, feed: whole, settledFeed: null }).items.filter(
        (item) => waitsForUser(item) && !listed.has(item.id),
      )
    : [];
  return {
    ...activity,
    items: [
      ...items.filter(waitsForUser),
      ...further,
      ...items.filter((item) => !waitsForUser(item)),
    ],
  };
}

/** The one that came last, wherever it stands. */
export const newestOf = (items: ReadonlyArray<ActivityItem>): ActivityItem | undefined =>
  items.reduce<ActivityItem | undefined>(
    (newest, item) => (newest === undefined || item.listedAt > newest.listedAt ? item : newest),
    undefined,
  );

/** The chat the user has in front of them. */
export interface LookedAtChat {
  readonly key: string;
  readonly since: string;
  /** What of it has a row, as `things`. */
  readonly listed: ReadonlyArray<string>;
}

/**
 * What comes into the chat the user is looking at needs no row, because they see it there. It gets
 * one when they leave without having answered it. What had a row before keeps it.
 */
export function withoutLookedAt(
  items: ReadonlyArray<ActivityItem>,
  /** The chat in front of the user now, if any. */
  key: string | null,
  /** The chat as of last time, which this gives back as it is while nothing changes. */
  before: LookedAtChat | null,
  time: () => string,
): { readonly items: ReadonlyArray<ActivityItem>; readonly chat: LookedAtChat | null } {
  if (key === null) return { items, chat: null };
  const chat = before?.key === key ? before : { key, since: time(), listed: [] };
  const shown = items.filter(
    ({ project, at, thing }) => project !== key || at <= chat.since || chat.listed.includes(thing),
  );
  const listed = shown.flatMap(({ project, thing }) => (project === key ? [thing] : []));
  return {
    items: shown.length === items.length ? items : shown,
    chat: listed.join() === chat.listed.join() ? chat : { ...chat, listed },
  };
}

/** Something goes on only once the user did or answered it. Everything else is news. */
export const waitsForUser = ({ needs }: Pick<ActivityItem, "needs">): boolean =>
  needs !== undefined;

/** When the user was last in each project's chat, on any device, by project key. */
export type ActivityVisits = Readonly<Record<string, string>>;

export function createActivityVisitsAtom(
  threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>,
) {
  // As text, because the shells change with every step of a chat and the visits hardly ever do.
  const family = Atom.family((key: string) =>
    Atom.make((get) =>
      JSON.stringify(
        Object.fromEntries(
          (JSON.parse(key) as ReadonlyArray<readonly [string, ScopedThreadRef]>).flatMap(
            ([project, ref]) => {
              const visitedAt = get(threadShellAtom(ref))?.lastVisitedAt;
              return visitedAt == null ? [] : [[project, visitedAt]];
            },
          ),
        ),
      ),
    ).pipe(Atom.withLabel("activity-visits")),
  );
  return (places: ReadonlyArray<ActivityPlace>) =>
    family(JSON.stringify(places.map(({ key, chatRef }) => [key, chatRef])));
}

/**
 * Whether a mention came in since the user last looked at Activity or was in its group. Its machine
 * is not told that they looked, so each device keeps for itself when they did.
 */
export const hasNewMention = (
  items: ReadonlyArray<ActivityItem>,
  visits: ActivityVisits,
  lookedAt: string,
): boolean =>
  items.some(
    ({ group, chat, project, at }) =>
      (group ?? chat) !== undefined && at > later(lookedAt, visits[project] ?? ""),
  );

/** When a project last had something for the user. Empty when it never did. */
const latestActivityAt = ({ workDone, activity }: ActivityProject, now: string): string =>
  [
    workDone?.latestAt ?? "",
    // One that was snoozed is new when it comes back.
    ...(activity?.snoozed ?? []).filter((until) => until <= now),
  ].reduce(later);

/**
 * What came in since the user last looked at Activity or was in the project's chat, and what to tell
 * its machine once they look. Every device then knows.
 */
export const newActivity = (
  projects: ReadonlyArray<ActivityProject>,
  visits: ActivityVisits,
  now: string,
): ReadonlyArray<{ readonly project: ActivityProject; readonly seenAt: string }> =>
  projects.flatMap((project) => {
    const latest = latestActivityAt(project, now);
    const known = later(project.workDone?.seenAt ?? "", visits[project.key] ?? "");
    return latest > known ? [{ project, seenAt: latest }] : [];
  });

/** What the user went through from Activity, which decides what stays marked as they go on. */
export interface ActivityReading {
  /** What they opened from it. */
  readonly opened: ReadonlySet<string>;
  /** By project: when they first opened its chat from Activity, and their visit before that. */
  readonly held: Readonly<
    Record<string, { readonly at: string; readonly visitedAt: string | undefined }>
  >;
}

export const NEW_ACTIVITY_READING: ActivityReading = { opened: new Set(), held: {} };

/** The user opened a message from Activity at this time. */
export const withOpened = (
  reading: ActivityReading,
  { key, project }: Pick<ActivityItem, "key" | "project">,
  visits: ActivityVisits,
  at: string,
): ActivityReading => ({
  opened: new Set(reading.opened).add(key),
  held:
    reading.held[project] === undefined
      ? { ...reading.held, [project]: { at, visitedAt: visits[project] } }
      : reading.held,
});

/** The user marked these as read. */
export const withRead = (
  reading: ActivityReading,
  items: ReadonlyArray<Pick<ActivityItem, "key">>,
): ActivityReading => ({
  ...reading,
  opened: new Set([...reading.opened, ...items.map(({ key }) => key)]),
});

/**
 * A message is read once the user was in its chat after it came, on any device. Opening one from
 * Activity leaves the earlier ones of the same chat marked until they are opened too.
 */
export function isActivityUnread(
  { key, project, at }: Pick<ActivityItem, "key" | "project" | "at">,
  { opened, held }: ActivityReading,
  visits: ActivityVisits,
): boolean {
  if (opened.has(key)) return false;
  const hold = held[project];
  const visited = hold !== undefined && at <= hold.at ? hold.visitedAt : visits[project];
  return visited === undefined || at > visited;
}

/**
 * What a click on a row leads to. A card waits above the composer, wherever its chat is, and has
 * its own buttons. A workflow has no chat.
 */
export const opens = ({
  run,
  card,
  message,
  known,
}: Pick<ActivityItem, "run" | "card" | "message" | "known">) =>
  run !== undefined
    ? ({ type: "run", run } as const)
    : card !== undefined
      ? ({ type: "chat" } as const)
      : ({ type: "message", message, known } as const);

/** The answer links already delivered with Notifications. Only in memory. */
export const notificationRepliesAtom = Atom.family((_threadKey: string) =>
  Atom.make<ReadonlyMap<string, readonly AnswerLink[]>>(new Map()).pipe(Atom.keepAlive),
);

/** Opening a settled notification can also supply an answer absent from the active list. */
export function rememberReply(
  registry: AtomRegistry.AtomRegistry,
  threadRef: ScopedThreadRef,
  messageId: string,
  originals: readonly AnswerLink[] | undefined,
) {
  if (!originals?.length) return;
  registry.update(notificationRepliesAtom(scopedThreadKey(threadRef)), (previous) => {
    if (sameOrigins(previous.get(messageId), originals)) return previous;
    return new Map(previous).set(messageId, originals);
  });
}

/** Active notifications can arrive while their chat is already open. */
export function rememberActivityReplies(
  registry: AtomRegistry.AtomRegistry,
  activity: Activity,
  projects: readonly ActivityPlace[],
) {
  const chats = new Map(projects.map(({ key, chatRef }) => [key, chatRef]));
  for (const list of [activity.items, activity.snoozed, activity.settled]) {
    for (const { group, chat, project, message, originals } of list) {
      if (!originals) continue;
      const thread = (group ?? chat)?.chatRef ?? chats.get(project);
      if (thread) rememberReply(registry, thread, group?.postId ?? message.id, originals);
    }
  }
}

/** What to keep ready to open, in the order the rows show. What waits is at the end of its chat. */
export const messagesToKeep = (
  items: ReadonlyArray<Pick<ActivityItem, "group" | "chat" | "card" | "project" | "message">>,
  projects: ReadonlyArray<ActivityPlace>,
): ReadonlyArray<MessageToKeep> => {
  const chats = new Map(projects.map(({ key, chatRef }) => [key, chatRef]));
  return items.flatMap(({ group, chat, card, project, message }) => {
    const threadRef = (group ?? chat)?.chatRef ?? chats.get(project);
    return threadRef === undefined || card !== undefined
      ? []
      : [{ threadRef, messageId: message.id }];
  });
};

/**
 * What takes the place of a message that leaves its list: the one below it, or else the one above.
 * `order` is the list as the user last saw it with that message, because more can have come in or
 * gone since.
 */
export function afterLeaving(
  shown: ReadonlyArray<ActivityItem>,
  order: ReadonlyArray<string>,
  id: string,
): ActivityItem | null {
  const others = new Map(shown.map((item) => [item.id, item]));
  others.delete(id);
  const at = order.indexOf(id);
  const first = (ids: ReadonlyArray<string>) => {
    const next = ids.find((other) => others.has(other));
    return next === undefined ? undefined : others.get(next);
  };
  return (
    first(order.slice(at + 1)) ??
    first(order.slice(0, Math.max(at, 0)).reverse()) ??
    [...others.values()].at(-1) ??
    null
  );
}
