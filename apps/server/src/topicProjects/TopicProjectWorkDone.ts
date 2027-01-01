import { type RunId, ThreadId, type TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import {
  isUserAuthoredMessage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { WorkDoneList, WorkDonePage } from "@t3tools/contracts/workDoneEntry";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import { withCurrentProductName } from "@t3tools/shared/productName";
import { sentMessageExtrasFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { isReplyFromHome } from "../agentGroups/AgentGroupPosts.ts";
import { answeredAmong, type Said } from "../orchestration-v2/answerCheck.ts";
import { projectTurnItemForWire } from "../orchestration-v2/WireProjection.ts";
import { findCoordinatedProject, type ThreadReads } from "./TopicProjectResponsibilities.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import {
  standsOpen,
  isSettledEntry,
  latestChain,
  latestNews,
  freshToWeigh,
  needOf,
  NO_WORK_DONE,
  addMessage,
  addReply,
  awaitedIn,
  quotedEntry,
  quotesLatest,
  shownMessages,
  startChain,
  type StoredWorkDone,
  unreadReplies,
  withoutReply,
  withReplyMoved,
  withReadReplies,
  workDonePage,
  type WorkDoneMessage,
  type WorkDoneState,
} from "./workDone.ts";

const isQuote = Schema.is(ResponseContextRecord);

/** The messages the user quotes, by the reply button or by a quote in the text. */
const quotedMessageIds = (
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>,
): ReadonlySet<string> =>
  new Set([
    ...(item.context?.records ?? []).flatMap((record) =>
      isQuote(record) ? [record.itemId, record.citation.messageId] : [],
    ),
    ...collectAssistantCitations(item.text).map(({ citation }) => citation.messageId),
  ]);

const toMessage = (
  item: OrchestrationV2TurnItem,
  type: WorkDoneMessage["type"],
): WorkDoneMessage => ({
  itemId: item.id,
  runId: item.runId,
  type,
  at: DateTime.formatIso(item.completedAt ?? item.startedAt ?? item.updatedAt),
});

/** What the user wrote back under a quote. It answers only what the entry says now. */
const toReply = (
  item: UserMessageItem,
  entry: StoredWorkDone,
  quoted: ReadonlySet<string>,
): WorkDoneMessage => ({
  ...toWritten(item),
  ...(quotesLatest(entry, quoted) ? {} : { isAside: true as const }),
});

type SpokenItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "user_message" | "dynamic_tool" }
>;
export type UserMessageItem = Extract<SpokenItem, { readonly type: "user_message" }>;

/**
 * A message that waits in the queue, as the item it becomes once its turn begins. The user is done
 * with what it answers now, and not only then.
 */
export const queuedItem = (
  message: OrchestrationV2ConversationMessage,
  runId: RunId,
): UserMessageItem | undefined => {
  const { createdBy, creationSource, threadId, text, context, attachments, updatedAt } = message;
  if (!isUserAuthoredMessage(message)) return undefined;
  return {
    createdBy,
    creationSource,
    id: IdAllocator.derive.userTurnItem({ messageId: message.id }),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "pending",
    title: null,
    startedAt: null,
    completedAt: null,
    // What it says since then can answer what came before that.
    updatedAt,
    type: "user_message",
    messageId: message.id,
    inputIntent: "queued_turn",
    text,
    ...(context === undefined ? {} : { context }),
    attachments,
  };
};

/** Tells the words of a message apart, over a restart too. */
export const digestOf = ({ text, context }: Pick<UserMessageItem, "text" | "context">): string =>
  Hash.string(JSON.stringify([text, context])).toString(36);

export const placeOf = ({
  runId,
  status,
}: UserMessageItem): Pick<WorkDoneMessage, "runId" | "isPending"> => ({
  runId,
  ...(status === "pending" ? { isPending: true as const } : {}),
});

/**
 * What the user wrote, under what it goes on with: what it quotes, or in a chat about one thing the
 * latest of it. Anything else starts a reply of its own, which shows once it has an answer.
 */
const withWritten = (state: WorkDoneState, item: UserMessageItem, isCaptain: boolean) => {
  const { threadId } = item;
  const quoted = quotedMessageIds(item);
  const entry = quotedEntry(state, threadId, quoted);
  if (entry !== undefined) return addReply(state, entry.id, toReply(item, entry, quoted));
  // A post in a group chat has no turn, and what a linked machine's user wrote is answered there.
  if (item.runId === null || isReplyFromHome(withCurrentProductName(item.text))) return state;
  const written = toWritten(item);
  const isKnown = state.entries.some(({ messages }) =>
    messages.some(({ itemId }) => itemId === written.itemId),
  );
  if (isKnown) return state;
  const latest = isCaptain ? undefined : latestChain(state, threadId);
  return latest === undefined
    ? startChain(state, threadId, written)
    : addReply(state, latest.id, written);
};

const toWritten = (item: UserMessageItem): WorkDoneMessage => ({
  ...toMessage(item, "reply"),
  ...placeOf(item),
  written: { messageId: item.messageId, digest: digestOf(item) },
});

export const readIn = Effect.fnUntraced(function* (threadId: ThreadId) {
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const project = Option.getOrUndefined(yield* findCoordinatedProject(projects, threadId));
  return yield* project === undefined ? chats.sent : projects.workDone(project.slug);
});

export const changeIn = Effect.fnUntraced(function* (
  threadId: ThreadId,
  edit: (state: WorkDoneState) => WorkDoneState,
) {
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const project = Option.getOrUndefined(yield* findCoordinatedProject(projects, threadId));
  if (project === undefined) {
    return yield* chats.changeSent((state) => [edit(state), undefined]);
  }
  yield* projects.changeWorkDone(project.slug, (state) =>
    Effect.succeed([edit(state), undefined] as const),
  );
});

/** What a reply said when it settled something, or undefined when it did not. */
export const digestKept = Effect.fnUntraced(function* (threadId: ThreadId, itemId: TurnItemId) {
  const { entries } = yield* readIn(threadId);
  return entries.flatMap(({ messages }) => messages).find((message) => message.itemId === itemId)
    ?.written?.digest;
});

/** Opens again what a message of the user answered: its agent never got it, or it was changed. */
export const takeBack = Effect.fn("TopicProjectWorkDone.takeBack")(function* (
  threadId: ThreadId,
  itemId: TurnItemId,
  /** The user still means it, so it stays owed an answer. */
  isLost = false,
) {
  const at = DateTime.formatIso(yield* DateTime.now);
  yield* changeIn(threadId, (state) => withoutReply(state, itemId, at, isLost));
});

/** Keeps up with where a message is that settled something. */
export const moveReply = Effect.fnUntraced(function* (item: UserMessageItem) {
  const { threadId } = item;
  const state = yield* readIn(threadId);
  const reply = toWritten(item);
  if (withReplyMoved(state, reply) === state) return;
  yield* changeIn(threadId, (current) => withReplyMoved(current, reply));
});

/** Its agent has what the user wrote in this turn. */
export const markRead = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
  const state = yield* readIn(threadId);
  if (withReadReplies(state, threadId, runId) === state) return;
  yield* changeIn(threadId, (current) => withReadReplies(current, threadId, runId));
});

/** The user's messages of which nothing shows yet that an agent has them. */
export const listUnread = Effect.gen(function* () {
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const states = yield* Effect.forEach(yield* projects.records, ({ slug }) =>
    projects.workDone(slug).pipe(Effect.orElseSucceed(() => NO_WORK_DONE)),
  );
  return [yield* chats.sent, ...states].flatMap(({ entries }) =>
    entries.flatMap((entry) => {
      const unread = new Set(unreadReplies(entry));
      return entry.messages.flatMap((message) => {
        const { itemId, runId, written, isPending } = message;
        return written !== undefined && (isPending === true || unread.has(message))
          ? [{ threadId: entry.threadId, itemId, runId, messageId: written.messageId }]
          : [];
      });
    }),
  );
});

/** An item of a chat that can belong to finished work: what the captain said or the user wrote. */
export const spokenItem = (event: OrchestrationV2DomainEvent): SpokenItem | undefined => {
  if (event.type !== "turn-item.updated") return undefined;
  const item = event.payload;
  if (item.type === "user_message") {
    return isUserAuthoredMessage(item) ? item : undefined;
  }
  return item.type === "dynamic_tool" &&
    item.status === "completed" &&
    sentMessageFromToolItem(item) !== undefined
    ? item
    : undefined;
};

/** The same in a chat that is no project's: what its agent sent, and that the user wrote back. */
const followChat = Effect.fnUntraced(function* (item: SpokenItem) {
  const store = yield* ChatNotificationStore.ChatNotificationStore;
  if (item.type === "dynamic_tool") {
    const { workDoneId } = sentMessageExtrasFromToolItem(item);
    if (workDoneId === undefined) return;
    const isOwn = (yield* store.sent).entries.some(
      ({ id, threadId }) => id === workDoneId && threadId === item.threadId,
    );
    if (!isOwn) return;
    return yield* store.changeSent((state) => [
      addMessage(state, workDoneId, toMessage(item, "news")),
      undefined,
    ]);
  }
  yield* store.changeSent((state) => [withWritten(state, item, false), undefined]);
});

const textOf = (item: OrchestrationV2TurnItem): string | undefined =>
  item.type === "dynamic_tool"
    ? sentMessageFromToolItem(item)
    : item.type === "assistant_message" || item.type === "user_message"
      ? item.text
      : undefined;

/** How far back it is read what the user may have meant. */
const RUNS_READ = 10;

/**
 * Settles the questions of this chat that the user just answered without quoting them, or while
 * quoting something older about them.
 */
export const settleAnswered = Effect.fn("TopicProjectWorkDone.settleAnswered")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  item: UserMessageItem,
  /** Where the message is by then. Undefined once the user changed it or took it back. */
  whereNow: () => Pick<WorkDoneMessage, "runId" | "isPending"> | undefined,
) {
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const project = Option.getOrUndefined(yield* findCoordinatedProject(projects, item.threadId));
  const { entries } =
    project === undefined ? yield* chats.sent : yield* projects.workDone(project.slug);
  const reply = toWritten(item);
  const quoted = quotedMessageIds(item);
  const quotedIn = quoted.size === 0 ? undefined : quotedEntry({ entries }, item.threadId, quoted);
  // A quote of anything else says well enough what it is about.
  if (quoted.size > 0 && (quotedIn === undefined || quotesLatest(quotedIn, quoted))) return;
  const open = entries.flatMap((entry) => {
    const news = latestNews(entry);
    return entry.threadId === item.threadId &&
      news !== undefined &&
      news.at < reply.at &&
      // What nobody looked at yet can turn out to ask for something, and this may be the answer.
      (standsOpen(entry, reply.at) || freshToWeigh(entry, reply.at) !== undefined)
      ? [{ entry, news }]
      : [];
  });
  if (open.length === 0) return;
  const { runs, thread } = yield* threads.getThreadRecords(item.threadId, ["runs"]);
  const since = open.reduce((first, { news }) => (news.at < first ? news.at : first), reply.at);
  const { turnItems } = yield* threads.getThreadRecords(item.threadId, ["turnItems"], {
    turnItemRunIds: [
      ...new Set([
        ...open.flatMap(({ news }) => news.runId ?? []),
        ...runs
          .toSorted((left, right) => left.ordinal - right.ordinal)
          .slice(-RUNS_READ)
          .map(({ id }) => id),
      ]),
    ],
    turnItemTypes: ["user_message", "assistant_message", "dynamic_tool"],
  });
  const about =
    quotedIn === undefined
      ? undefined
      : (yield* threads.getThreadRecords(item.threadId, ["turnItems"], {
          turnItemIds: quotedIn.messages.flatMap(({ itemId }) =>
            quoted.has(itemId) ? [itemId] : [],
          ),
        })).turnItems
          .map(textOf)
          .find((text) => text !== undefined);
  const asked = new Map<TurnItemId, string>();
  const isQuestion = new Set(open.map(({ news }) => news.itemId));
  const said = turnItems.flatMap((other): ReadonlyArray<Said> => {
    const by = other.type === "user_message" && isUserAuthoredMessage(other) ? "user" : "agent";
    const text = textOf(other);
    const { at } = toMessage(other, "news");
    if (text === undefined || text.trim() === "" || other.id === item.id) return [];
    if (isQuestion.has(other.id)) asked.set(other.id, text);
    return isQuestion.has(other.id) || at < since ? [] : [{ by, text, at }];
  });
  const answered = yield* answeredAmong(
    {
      questions: open.map(({ entry, news }) => ({
        entry,
        news,
        at: news.at,
        text: [entry.title, asked.get(news.itemId)].filter(Boolean).join("\n\n"),
      })),
      said,
      wrote: { text: item.text, at: reply.at, about },
    },
    thread.modelSelection,
  );
  if (answered.length === 0) return;
  const settle = (state: WorkDoneState) => {
    const where = whereNow();
    if (where === undefined) return state;
    const { isPending: _, ...written } = reply;
    return answered.reduce((changed, { entry: { id }, news }) => {
      const now = changed.entries.find((entry) => entry.id === id);
      // Asked again meanwhile, it was not answered yet.
      return now !== undefined && latestNews(now)?.itemId === news.itemId
        ? addReply(changed, id, { ...written, ...where })
        : changed;
    }, state);
  };
  if (project === undefined) {
    yield* chats.changeSent((state) => [settle(state), undefined]);
  } else {
    yield* projects.changeWorkDone(project.slug, (state) =>
      Effect.succeed([settle(state), undefined] as const),
    );
  }
});

/**
 * Puts a message of a project's main chat under the finished work it belongs to: the captain's news
 * by the id it was sent with, the user's reply by what it quotes, and what the captain says next.
 */
export const follow = Effect.fn("TopicProjectWorkDone.follow")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  item: SpokenItem,
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const project = yield* findCoordinatedProject(store, item.threadId);
  if (Option.isNone(project)) return yield* followChat(item);
  const { slug } = project.value;
  const add = (id: string, type: "news" | "answer") =>
    store.changeWorkDone(slug, (state) =>
      Effect.succeed([addMessage(state, id, toMessage(item, type)), undefined] as const),
    );
  if (item.type === "dynamic_tool") {
    const { workDoneId } = sentMessageExtrasFromToolItem(item);
    if (workDoneId !== undefined) return yield* add(workDoneId, "news");
  }
  if (item.type === "user_message") {
    return yield* store.changeWorkDone(slug, (state) =>
      Effect.succeed([withWritten(state, item, true), undefined] as const),
    );
  }
  const state = yield* store.workDone(slug);
  const awaited = item.runId === null ? undefined : awaitedIn(state, item.runId);
  if (awaited === undefined || item.runId === null) return;
  const { turnItems } = yield* threads.getThreadRecords(item.threadId, ["turnItems"], {
    turnItemRunIds: [item.runId],
    turnItemTypes: ["user_message"],
  });
  const lastWritten = turnItems
    .filter(
      (written) =>
        written.type === "user_message" &&
        isUserAuthoredMessage(written) &&
        written.ordinal < item.ordinal,
    )
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .at(-1);
  // Once the user went on to something else, what the captain says is about that.
  if (lastWritten?.id === awaited.reply.itemId) yield* add(awaited.entry.id, "answer");
});

interface PageQuery {
  readonly before?: string | undefined;
  readonly list?: WorkDoneList | undefined;
}

/** One page of a project's finished work. */
export const readPage = Effect.fn("TopicProjectWorkDone.readPage")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  slug: string,
  query: PageQuery = {},
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  return yield* readEntries(threads, yield* store.workDone(slug), query);
});

/** A page of entries with the chats' own messages. What a chat no longer has is left out. */
export const readEntries = Effect.fn("TopicProjectWorkDone.readEntries")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  state: WorkDoneState,
  query: PageQuery,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const { entries, next } = workDonePage(state, { ...query, now });
  const wanted = Map.groupBy(
    entries.flatMap((entry) =>
      shownMessages(entry).map(({ itemId }) => ({ itemId, threadId: entry.threadId })),
    ),
    ({ threadId }) => threadId,
  );
  const items = new Map<TurnItemId, OrchestrationV2TurnItem>();
  for (const [threadId, messages] of wanted) {
    const { turnItems } = yield* (
      threads
        .getThreadRecords(ThreadId.make(threadId), ["turnItems"], {
          turnItemIds: messages.map(({ itemId }) => itemId),
        })
        // A deleted chat takes its messages with it.
        .pipe(Effect.orElseSucceed(() => ({ turnItems: [] })))
    );
    for (const item of turnItems) items.set(item.id, item);
  }
  return {
    entries: entries.flatMap((stored) => {
      const {
        messages,
        proof: _proof,
        owed: _owed,
        need: _need,
        isJustRead: _read,
        ...entry
      } = stored;
      const needs = isSettledEntry(stored, now) ? undefined : needOf(stored);
      const shown = shownMessages({ messages }).flatMap(
        ({ itemId }): OrchestrationV2ProjectedTurnItem[] => {
          const item = items.get(itemId);
          return item === undefined
            ? []
            : [
                {
                  position: item.ordinal,
                  visibility: "local",
                  sourceThreadId: item.threadId,
                  sourceItemId: item.id,
                  item: projectTurnItemForWire(item),
                },
              ];
        },
      );
      return shown.some(
        ({ item }) => item.type === "dynamic_tool" || item.id === entry.answer?.itemId,
      )
        ? [{ ...entry, ...(needs === undefined ? {} : { needs }), items: shown }]
        : [];
    }),
    ...(next === undefined ? {} : { next }),
  } satisfies WorkDonePage;
});
