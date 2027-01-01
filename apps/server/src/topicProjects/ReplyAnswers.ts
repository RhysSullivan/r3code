import {
  CommandId,
  MessageId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  isUserAuthoredMessage,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { wordsBesideQuotes } from "@t3tools/shared/assistantCitations";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { sentMessageExtrasFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { asksNothing, type OwedAnswer, repliesAnswered } from "../orchestration-v2/answerCheck.ts";
import {
  captainReminderMessage,
  isOpenCaptainTask,
  isSaid,
  REMINDER_MESSAGE_PREFIX,
  isHandedOver,
  requestTracer,
  workSentTo,
} from "../orchestration-v2/captain.ts";
import * as SeenMessages from "../push/SeenMessages.ts";
import {
  answerTurns,
  callerIdOf,
  isReplyReminder,
  replyReminderId,
  turnOf,
  worksForAgent,
} from "./answerTurns.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import type { ThreadReads } from "./TopicProjectResponsibilities.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { changeIn, readIn } from "./TopicProjectWorkDone.ts";
import {
  NO_WORK_DONE,
  isShown,
  type OwedReply,
  owedIn,
  type StoredWorkDone,
  type WorkDoneMessage,
  withAnswer,
  withAnswerElsewhere,
  withHeldBack,
  withNoAnswer,
  withoutOwed,
  withReminder,
  withSeenAnswers,
} from "./workDone.ts";

/** A plain message in the middle of a long turn can be the answer. Most turns are over by then. */
const MID_TURN = "20 seconds";
/** How many of those are read for one reply, before the end of the turn has to tell. */
const MID_TURN_READ = 12;
/** How many of its last messages are read when a turn ended without a clear answer. */
const WEIGHED_AT_END = 6;
/** Of how many. Well below what `withHeldBack` keeps, so that nothing is judged again. */
const LOOKED_BACK = 20;
/** What goes on by itself, such as after a restart, has begun by then. */
const GRACE_MS = 60_000;
/** A chat that is busy with something else is not asked in between, for this long. */
const BUSY_MS = 10 * 60_000;
/** One that goes on so soon once its model may work again needs no word. */
const LIMIT_WAIT_MS = 30 * 60_000;
/** What the user reads as it comes in needs no notification. */
const JUST_NOW_MS = 60_000;
/** How long what an agent promised can still come back under the reply. */
const OWED_FOR_MS = 3 * 24 * 60 * 60_000;
/** An agent that cannot be reached for this long is not asked any more. */
const ASKED_FOR_MS = 60 * 60_000;
const NO_ANSWER = "It stopped before it answered you";
const NO_ANSWER_LIMIT = "No answer yet: its model is at its limit";
/** What is only kept to spare a second check. */
const REMEMBERED = 1_000;

const LIVE: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

type AgentItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "assistant_message" | "dynamic_tool" }
>;

/** What the agent of a chat says to the user in it. A captain's own text is folded away. */
const saidIn = (item: OrchestrationV2TurnItem, isCaptain: boolean): string | undefined => {
  if (item.type === "dynamic_tool") {
    return item.status === "completed" ? sentMessageFromToolItem(item) : undefined;
  }
  return item.type === "assistant_message" && !isCaptain && !item.streaming && item.text.trim()
    ? item.text
    : undefined;
};

const timeOf = (item: OrchestrationV2TurnItem) =>
  DateTime.formatIso(item.completedAt ?? item.startedAt ?? item.updatedAt);

const messageOf = (item: AgentItem, text: string) => ({
  itemId: item.id,
  runId: item.runId,
  at: timeOf(item),
  text,
  ...(item.type === "assistant_message" ? { messageId: item.messageId } : {}),
});

/** One that nothing has looked at yet, after the last answer that the user was told of. */
const isUnweighed = (
  entry: Pick<StoredWorkDone, "updatedAt" | "answer">,
  { toldItemId, toldAt, heldBack }: OwedReply,
  item: AgentItem,
) =>
  heldBack?.includes(item.id) !== true &&
  toldItemId !== item.id &&
  (toldItemId === undefined ||
    isMentionIn(entry, item) ||
    timeOf(item) > (toldAt ?? entry.updatedAt));

/** The user took what they wrote out of the queue again. */
const isTakenBack = ({ status, startedAt }: OrchestrationV2Run) =>
  status === "cancelled" && startedAt === null;

/** The agent sent it as newer word on the very entry that the user replied to. */
const isMentionIn = ({ answer }: Pick<StoredWorkDone, "answer">, { id }: AgentItem) =>
  answer?.itemId === id;

/** For any chat but a captain's, which has its own reminder. The turn may never have read the reply. */
const reminderMessage = (
  threadId: ThreadId,
  runId: RunId,
  replies: ReadonlyArray<{ readonly itemId: TurnItemId; readonly wrote: string }>,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> => ({
  type: "message.dispatch",
  commandId: CommandId.make(
    `server:reply-unanswered:${runId}:${replies.map(({ itemId }) => itemId).join(":")}`,
  ),
  threadId,
  messageId: replyReminderId(runId, replies),
  text: `[T3 Code: the user wrote to you in this chat, and nothing you said since reached them as the answer. They wrote: ${replies.map(({ wrote }) => JSON.stringify(wrote)).join(" and ")} Do what it asks if that is still to be done, and answer them now in this chat, in full, also if you wrote the result here already in a turn that they did not begin: T3 Code brings this answer to their Notifications.]`,
  notification: {
    source: { kind: "system" },
    outcome: "updated",
    summary: "The user's reply has no answer yet",
  },
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

/** For the agent that gave a thread its work: it tells the user what comes of that. */
const handOverMessage = (
  callerId: ThreadId,
  { id, title, latestRunId }: OrchestrationV2ThreadShell,
  replies: ReadonlyArray<{ readonly itemId: TurnItemId; readonly wrote: string }>,
  isPartly: boolean,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> => ({
  type: "message.dispatch",
  commandId: CommandId.make(
    `server:reply-handed-over:${latestRunId}:${replies.map(({ itemId }) => itemId).join(":")}`,
  ),
  threadId: callerId,
  messageId: MessageId.make(
    `message:reply-handed-over:${latestRunId}:${replies.map(({ itemId }) => itemId).join(":")}`,
  ),
  text: `[T3 Code: the user wrote in thread ${JSON.stringify(title)} (${id}), which works for you. Its turn is over, and ${isPartly ? "they had only a part of the answer there" : "they had no answer there"}. They wrote: ${replies.map(({ wrote }) => JSON.stringify(wrote)).join(" and ")} If that asks for something, they still wait for it, and only you can see that they get it. Tell them once, with the result if there is one, or, if you work for another agent, put it at the top of your report with the word that they wait for it. Do nothing if they only approved or gave something, or if they know already.]`,
  notification: {
    source: { kind: "system" },
    outcome: "updated",
    summary: "The user waits for an answer from a thread",
    threads: [{ threadId: id }],
  },
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

/** Every chat with a reply of the user that waits for an answer. */
const owingChats = Effect.gen(function* () {
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const states = yield* Effect.forEach(yield* projects.records, ({ slug }) =>
    projects.workDone(slug).pipe(Effect.orElseSucceed(() => NO_WORK_DONE)),
  );
  return new Set(
    [yield* chats.sent, ...states].flatMap((state) =>
      owedIn(state).map(({ entry }) => entry.threadId),
    ),
  );
});

/**
 * Brings what an agent answers to a reply of the user back to their Notifications. Before that the
 * reply stays owed, also after "on it". When the work ends in silence, the agent is asked once, and
 * then the user is told. Of a thread that works for another agent, that agent is told instead.
 */
export const make = Effect.fn("ReplyAnswers.make")(function* <E, F>(
  threads: ThreadReads<E>,
  dispatch: (command: OrchestrationV2Command) => Effect.Effect<unknown, F>,
) {
  const seen = yield* SeenMessages.SeenMessages;
  const lock = yield* KeyedLock.make<ThreadId>();
  /** Told of more than once, and one check of each is enough. What it found is in the entry. */
  const checked = new Set<TurnItemId>();
  const midTurn = new Map<TurnItemId, number>();
  /** How each chat was when its work was still under way, so that a quiet one is not read again. */
  const underWay = new Map<ThreadId, string>();
  /** Since when an agent could not be asked. */
  const unreachable = new Map<ThreadId, number>();

  /** When the user had it in front of them, also while it was still being written. */
  const seenSince = (item: AgentItem) => {
    const id = item.type === "assistant_message" ? item.messageId : item.id;
    const from = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
    return seen.at(item.threadId, id) >= from
      ? Effect.map(DateTime.now, DateTime.formatIso)
      : Effect.undefined;
  };

  const owedTo = Effect.fnUntraced(function* (threadId: ThreadId, before?: string) {
    return owedIn(yield* readIn(threadId), threadId).filter(
      ({ owed, reply }) =>
        // One that still waits in the queue has reached nobody.
        reply.isPending !== true && (before === undefined || owed.at < before),
    );
  });

  const wordsOf = Effect.fnUntraced(function* (
    threadId: ThreadId,
    owed: ReadonlyArray<Effect.Success<ReturnType<typeof owedTo>>[number]>,
  ) {
    // The entry can have newer words by now than those the user replied to.
    const repliedTo = owed.map(({ entry, owed: { at } }) =>
      entry.messages.findLast((message) => message.type === "news" && message.at < at),
    );
    const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
      turnItemIds: [...owed.map(({ reply }) => reply), ...repliedTo].flatMap((message) =>
        message === undefined ? [] : [message.itemId],
      ),
    });
    return owed.map((one, index) => {
      const item = turnItems.find(({ id }) => id === one.reply.itemId);
      const news = turnItems.find(({ id }) => id === repliedTo[index]?.itemId);
      const { title, opening } = one.entry;
      return {
        ...one,
        about:
          (news && saidIn(news, false)) ??
          ([title, opening].filter(Boolean).join(": ") || undefined),
        wrote: item?.type === "user_message" ? wordsBesideQuotes(item.text) : "",
      } satisfies OwedAnswer & (typeof owed)[number];
    });
  });

  /**
   * A yes or a code for an agent that works for another needs no answer. If something goes wrong with
   * it, the agent says so by itself.
   */
  const withoutNods = Effect.fnUntraced(function* (
    shell: OrchestrationV2ThreadShell,
    owed: Effect.Success<ReturnType<typeof owedTo>>,
  ) {
    if (owed.length === 0 || !worksForAgent(shell)) return owed;
    const nods = new Set(
      (yield* wordsOf(shell.id, owed)).flatMap(({ wrote, reply }) =>
        asksNothing(wrote) ? [reply.itemId] : [],
      ),
    );
    if (nods.size === 0) return owed;
    const isNod = ({ reply }: (typeof owed)[number]) => nods.has(reply.itemId);
    yield* changeIn(shell.id, (state) =>
      owed
        .filter(isNod)
        .reduce((left, { entry, reply }) => withoutOwed(left, entry.id, reply.itemId), state),
    );
    return owed.filter((one) => !isNod(one));
  });

  /** Whether something the agent said answers what the user wrote back. False when none can tell. */
  const weigh = Effect.fn("ReplyAnswers.weigh")(function* (
    item: AgentItem,
    /** Not needed for what it sent them, which can always be the answer. */
    chat?: Effect.Success<ReturnType<typeof readChat>>,
  ) {
    const { threadId } = item;
    const startedAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
    const owed = (yield* owedTo(threadId, startedAt)).filter(
      ({ entry, owed, reply }) =>
        isUnweighed(entry, owed, item) && chat?.canAnswer(item, reply.itemId) !== false,
    );
    const shell = owed.length === 0 ? null : yield* threads.getThreadShell(threadId);
    if (shell === null) return true;
    const text = saidIn(item, shell.captain != null);
    if (text === undefined) return true;
    const isForAgent = worksForAgent(shell);
    const { workDoneId } =
      item.type === "dynamic_tool"
        ? sentMessageExtrasFromToolItem(item)
        : { workDoneId: undefined };
    let isJudged = true;
    const { answered: verdicts, title } = yield* repliesAnswered(
      yield* wordsOf(threadId, owed),
      text,
      shell.modelSelection,
      isForAgent,
    ).pipe(
      // What it sent them in the turn of their reply is for them. Only the end tells of other text.
      Effect.catchCause((cause) =>
        Effect.logInfo("could not check whether a message answers a reply", {
          threadId,
          cause,
        }).pipe(
          Effect.tap(() => Effect.sync(() => (isJudged = false))),
          Effect.as({
            title: undefined,
            answered:
              item.type === "dynamic_tool"
                ? owed
                    .filter(({ reply }) => reply.runId === item.runId)
                    .slice(0, 1)
                    .map((reply) => ({ reply, more: workDoneId === undefined }))
                : [],
          }),
        ),
      ),
    );
    // A captain has many things under way, so it can send something else under that title, or only
    // a part, and one that works for an agent may still need something. Any other chat is about one
    // thing, and what it sends itself is its answer.
    const own = owed.find(({ entry }) => isMentionIn(entry, item));
    const isWhole =
      workDoneId !== undefined && !(isJudged && (shell.captain != null || isForAgent));
    const answered = [
      ...(own !== undefined && (isWhole || verdicts.some(({ reply }) => reply === own))
        ? [verdicts.find(({ reply }) => reply === own) ?? { reply: own, more: false }]
        : []),
      ...verdicts.filter(({ reply }) => reply !== own),
    ].map(({ reply, more }) => ({ reply, more: more && !isWhole }));
    if (isJudged) {
      const isAnswered = new Set(answered.map(({ reply }) => reply.owed.itemId));
      const heldBack = owed.filter(({ owed }) => !isAnswered.has(owed.itemId));
      yield* changeIn(threadId, (state) =>
        heldBack.reduce(
          (left, { entry, owed }) => withHeldBack(left, entry.id, owed.itemId, item.id),
          state,
        ),
      );
    }
    const [first, ...others] = answered;
    if (first === undefined) return isJudged;
    const seenAt = yield* seenSince(item);
    yield* changeIn(threadId, (state) => {
      const { entry, owed: reply } = first.reply;
      const told =
        workDoneId === undefined
          ? withAnswer(state, entry.id, reply.itemId, messageOf(item, text), {
              title,
              more: first.more,
              seenAt,
            })
          : withAnswerElsewhere(state, entry.id, reply.itemId, workDoneId, messageOf(item, text), {
              more: first.more,
              seenAt,
            });
      // One message for several of them is one notification.
      return others.reduce(
        (left, { reply: other, more }) =>
          more
            ? withHeldBack(left, other.entry.id, other.owed.itemId, item.id)
            : withoutOwed(left, other.entry.id, other.owed.itemId),
        told,
      );
    });
    return true;
  });

  const followMessage = Effect.fn("ReplyAnswers.followMessage")(function* (item: AgentItem) {
    const { id, threadId } = item;
    if (checked.has(id)) return;
    if ((yield* owedTo(threadId)).length === 0) return;
    if (checked.size > REMEMBERED) checked.clear();
    checked.add(id);
    let chat: Effect.Success<ReturnType<typeof readChat>> | undefined;
    if (item.type === "assistant_message") {
      yield* Effect.sleep(MID_TURN);
      const shell = yield* threads.getThreadShell(threadId);
      if (shell === null || shell.captain != null || shell.activeRunId !== item.runId) return;
      const all = yield* withoutNods(shell, yield* owedTo(threadId));
      if (all.length === 0) return;
      const read = (chat = yield* readChat(shell, all));
      const owed = all.filter(({ reply }) => read.canAnswer(item, reply.itemId));
      if (owed.length === 0) return;
      if (midTurn.size > REMEMBERED) midTurn.clear();
      const isRead = owed.every(({ owed: { itemId } }) => {
        const count = midTurn.get(itemId) ?? 0;
        midTurn.set(itemId, count + 1);
        return count >= MID_TURN_READ;
      });
      if (isRead) return;
    }
    yield* lock.withLock(threadId, weigh(item, chat));
  });

  /** A chat since the first of these replies. */
  const readChat = Effect.fnUntraced(function* (
    shell: OrchestrationV2ThreadShell,
    owed: Effect.Success<ReturnType<typeof owedTo>>,
  ) {
    const { runs, subagents } = yield* threads.getThreadRecords(shell.id, ["runs", "subagents"]);
    const first = Math.min(
      ...runs
        .filter(({ id }) => owed.some(({ reply }) => reply.runId === id))
        .map(({ ordinal }) => ordinal),
    );
    const since = runs.filter(({ ordinal }) => ordinal >= first);
    const turn = turnOf(runs);
    const { turnItems } = yield* threads.getThreadRecords(shell.id, ["turnItems"], {
      turnItemRunIds: [...new Set(since.flatMap(({ id }) => [turn(id), id]))],
      turnItemTypes: [
        "user_message",
        "notification",
        "run_interrupt_request",
        "dynamic_tool",
        "assistant_message",
      ],
    });
    const sentTo = workSentTo(turnItems);
    const requestsOf = requestTracer({ runs: since, tasks: subagents, items: turnItems, sentTo });
    const { canAnswer, isBegunByUser } = answerTurns({
      runs,
      items: turnItems,
      isReport: worksForAgent(shell),
      isFromUser: isUserAuthoredMessage,
      isReminder: isReplyReminder,
    });
    return { shell, runs, subagents, turnItems, sentTo, requestsOf, canAnswer, isBegunByUser };
  });

  /** What of a chat belongs to one reply, and whether work for it is still open. */
  const lookAt = (
    {
      shell,
      runs,
      subagents,
      turnItems: all,
      sentTo,
      requestsOf,
      canAnswer,
    }: Effect.Success<ReturnType<typeof readChat>>,
    reply: WorkDoneMessage,
  ) => {
    const isCaptain = shell.captain != null;
    const own = runs.find(({ id }) => id === reply.runId);
    if (own === undefined) return undefined;
    const since = runs.filter(({ ordinal }) => ordinal >= own.ordinal);
    const turnItems = all.filter((item) => since.some(({ id }) => id === item.runId));
    // A captain has many things under way, and any other chat goes on with the same one.
    const isFor = (runId: RunId | null | undefined) =>
      runId === own.id || (isCaptain ? requestsOf(runId).has(own.id) : runId != null);
    // What the user wrote later and took out of the queue again says nothing about this.
    const related = since.filter((run) => isFor(run.id) && (run === own || !isTakenBack(run)));
    const writtenAt = turnItems.find(({ id }) => id === reply.itemId)?.ordinal ?? 0;
    const spoken = turnItems
      .filter((item) => item.runId !== null && related.some(({ id }) => id === item.runId))
      .filter(({ ordinal }) => ordinal > writtenAt)
      .toSorted((left, right) => left.ordinal - right.ordinal);
    const said = spoken.flatMap((item) => {
      const text = saidIn(item, isCaptain);
      return text !== undefined &&
        (item.type === "dynamic_tool" || item.type === "assistant_message")
        ? [{ item, text }]
        : [];
    });
    const heard = said.filter(({ item }) => canAnswer(item, reply.itemId));
    return {
      isTakenBack: isTakenBack(own),
      isLive: related.some(({ status }) => LIVE.has(status)),
      isStopped: spoken.some(
        (item) =>
          item.type === "run_interrupt_request" &&
          item.status === "completed" &&
          // An agent's stop leaves the user without an answer they wait for.
          item.stoppedBy === undefined &&
          related.at(-1)?.id === item.runId,
      ),
      isOpen:
        shell.pendingRuntimeRequest !== null ||
        subagents.some(
          (task) =>
            isOpenCaptainTask(task) &&
            (!isCaptain || [task.runId, ...sentTo(task.childThreadId)].some(isFor)),
        ) ||
        (shell.pendingBackgroundTasks ?? []).some(
          ({ awaited, kind, runId }) =>
            (awaited === true || kind === "subagent") && (!isCaptain || isFor(runId)),
        ),
      related,
      /** What can be the answer. */
      heard,
      /** What it wrote in other turns, which does not reach them. */
      unheard: said.filter((one) => !heard.includes(one)),
      /** What each turn that ended well ended on. A captain says other things there too. */
      endings: isCaptain
        ? []
        : related.flatMap(({ id, status, ordinal }) => {
            const last = heard.findLast(({ item }) => item.runId === id);
            return status === "completed" && last?.item.type === "assistant_message"
              ? [{ ...last, ordinal }]
              : [];
          }),
      isHandedOver: spoken.some((item) => isHandedOver(item, subagents)),
      /** They got a message here since, whatever it was about. */
      isTold: turnItems.some(
        (item) =>
          item.ordinal > writtenAt &&
          saidIn(item, isCaptain) !== undefined &&
          canAnswer(item, reply.itemId),
      ),
      latest: related.reduce((last, run) => (run.ordinal > last.ordinal ? run : last), own),
      // After a turn that broke off, a captain is only asked to put the message in its list.
      isReminded: runs.some(
        ({ id, status }) =>
          status === "completed" &&
          related.some(({ userMessageId }) => userMessageId === `${REMINDER_MESSAGE_PREFIX}${id}`),
      ),
    };
  };

  /** The turn of what the user wrote next in this chat, also while that still waits in the queue. */
  const nextIn = (
    { runs, shell, turnItems }: Effect.Success<ReturnType<typeof readChat>>,
    entries: ReadonlyArray<StoredWorkDone>,
    owed: OwedReply,
    reply: WorkDoneMessage,
  ) => {
    const later = new Set(
      entries
        .flatMap(({ threadId, messages }) => (threadId === shell.id ? messages : []))
        .flatMap(({ type, at, runId }) =>
          type === "reply" && at > owed.at && runId !== reply.runId ? [runId] : [],
        ),
    );
    const own = runs.find(({ id }) => id === reply.runId)?.ordinal ?? 0;
    for (const item of turnItems) {
      if (item.type === "user_message" && isUserAuthoredMessage(item)) later.add(item.runId!);
    }
    return Math.min(
      ...runs.flatMap(({ id, ordinal }) => (ordinal > own && later.has(id) ? [ordinal] : [])),
    );
  };

  /** Who tells the user what comes of a thread's work. Undefined when that one is gone, or not here. */
  const callerOf = Effect.fnUntraced(function* (shell: OrchestrationV2ThreadShell) {
    const id = callerIdOf(shell);
    const caller = id === null ? null : yield* threads.getThreadShell(id);
    return caller === null || caller.deletedAt !== null || caller.archivedAt !== null
      ? undefined
      : caller.id;
  });

  const settleOne = Effect.fn("ReplyAnswers.settleOne")(function* (
    chat: Effect.Success<ReturnType<typeof readChat>>,
    one: Effect.Success<ReturnType<typeof owedTo>>[number],
    isWeighed = false,
  ) {
    const { shell } = chat;
    const { id: threadId } = shell;
    const { entry, owed, reply } = one;
    const isCaptain = shell.captain != null;
    const forget = changeIn(threadId, (state) => withoutOwed(state, entry.id, owed.itemId));
    const seenIn = lookAt(chat, reply);
    if (seenIn === undefined) return "later" as const;
    const { isLive, isStopped, isOpen, heard, endings, isTold, latest, isReminded } = seenIn;
    const isForAgent = worksForAgent(shell);
    /** Since what they last heard, it wrote more in turns that they did not begin. */
    const isUnheard = seenIn.unheard.some(({ item }) => timeOf(item) > (owed.toldAt ?? owed.at));
    // They know that it goes on elsewhere, so its agent has nothing to add before the result.
    const isPassedOn = seenIn.isHandedOver && heard.length > 0 && !isUnheard;
    // They stopped it, or took their message out of the queue again.
    if (seenIn.isTakenBack || (isStopped && endings.length === 0)) return yield* forget;
    const isUnderWay = isLive || isOpen;
    const endedOn = new Set(endings.map(({ item }) => item.id));
    // What a turn ended on can answer them while other work goes on. Of what it said on its way,
    // only what it sent them counts, unless it broke off.
    const doubted = heard
      .filter(
        ({ item }) =>
          endedOn.has(item.id) ||
          (!isUnderWay &&
            (isCaptain ||
              // What its turn ended on was for another agent, so it answered them before that.
              isForAgent ||
              item.type === "dynamic_tool" ||
              latest.status !== "completed")),
      )
      // An entry only remembers the last ones that were no answer.
      .slice(-LOOKED_BACK)
      .filter(({ item }) => isUnweighed(entry, owed, item))
      .slice(-WEIGHED_AT_END)
      .toReversed();
    let isJudged = true;
    for (const { item } of isWeighed ? [] : doubted) {
      if (!(yield* weigh(item, chat))) isJudged = false;
    }
    if (doubted.length > 0 && isJudged && !isWeighed) return "again" as const;
    if (isUnderWay) return "under way" as const;
    const { remindedAt, toldItemId } = owed;
    const { entries } = yield* readIn(threadId);
    /** What the chat ended on before their next message. Whatever came earlier can be "on it". */
    const next = nextIn(chat, entries, owed, reply);
    const lastTurn = seenIn.related.findLast(({ ordinal }) => ordinal < next)?.id;
    const ending = isJudged
      ? // Nobody else tells the user how a turn of theirs ended.
        isForAgent || !chat.isBegunByUser(latest.id)
        ? undefined
        : endings.findLast(({ item }) => item.runId === latest.id)
      : // No model can tell, so this has to do.
        endings.findLast(({ item }) => item.runId === lastTurn);
    if (isStopped && (isJudged || ending === undefined)) return yield* forget;
    // The last words of a turn that ended well are its answer, whatever a model makes of them.
    const isAnswerLast =
      ending !== undefined &&
      ending.item.id !== toldItemId &&
      (toldItemId === undefined || isUnweighed(entry, owed, ending.item));
    const last =
      (isAnswerLast
        ? ending
        : isJudged
          ? undefined
          : doubted.find(({ item }) => item.type === "dynamic_tool" || item.runId === lastTurn)) ??
      // Asked for the answer, it says something else than a model would take for one.
      (remindedAt === undefined || toldItemId !== undefined
        ? undefined
        : heard.findLast(({ item }) => timeOf(item) >= remindedAt));
    const now = yield* Clock.currentTimeMillis;
    const isOld = now - Date.parse(owed.at) > OWED_FOR_MS;
    const caller = isForAgent ? yield* callerOf(shell) : undefined;
    const isToldAll =
      toldItemId !== undefined && (last === undefined || last.item.id === toldItemId);
    const isTheirTurn = isCaptain || chat.isBegunByUser(latest.id);
    /** The work went on after what they last heard, and ended without the rest. */
    const isCutShort =
      !isTheirTurn &&
      !seenIn.isHandedOver &&
      heard.find(({ item }) => item.id === toldItemId)?.item.runId !== latest.id;
    if (
      isToldAll &&
      caller === undefined &&
      !((isUnheard || isCutShort) && remindedAt === undefined)
    ) {
      // Said to be a part, the rest can still come, in whatever way. What a model took for no answer
      // is left at that once they go on with something else.
      const isPart = owed.heldBack?.includes(toldItemId) !== true;
      const isLeftOpen = seenIn.isHandedOver || isPart || next === Infinity;
      return !isCaptain && isLeftOpen && !isOld ? ("under way" as const) : yield* forget;
    }
    if (last !== undefined && !isToldAll) {
      const { item, text } = last;
      // One message for several of them is one notification.
      const isTaken = entries.some(
        ({ id, answer }) => id !== entry.id && answer?.itemId === item.id,
      );
      if (isTaken) {
        if (caller !== undefined && !isJudged) return { type: "hand over" as const, id: caller };
        // It answered only the other one of what they wrote at once.
        const isOther = !isCaptain && isJudged && owed.heldBack?.includes(item.id) === true;
        return isOther && next === Infinity && !isOld ? ("under way" as const) : yield* forget;
      }
      const { workDoneId } =
        item.type === "dynamic_tool"
          ? sentMessageExtrasFromToolItem(item)
          : { workDoneId: undefined };
      const { title } =
        workDoneId === undefined
          ? yield* repliesAnswered(
              yield* wordsOf(threadId, [one]),
              text,
              shell.modelSelection,
              isForAgent,
            ).pipe(Effect.catchCause(() => Effect.succeed({ title: undefined })))
          : { title: undefined };
      const seenAt = yield* seenSince(item);
      return yield* changeIn(threadId, (state) =>
        workDoneId === undefined
          ? withAnswer(state, entry.id, owed.itemId, messageOf(item, text), {
              title,
              // "I tell you on Friday" is no answer yet, and neither is what a model takes for none.
              // When none can tell, its caller can.
              more: isJudged
                ? !isCaptain &&
                  remindedAt === undefined &&
                  (seenIn.isHandedOver || owed.heldBack?.includes(item.id) === true)
                : caller !== undefined,
              seenAt,
            })
          : withAnswerElsewhere(state, entry.id, owed.itemId, workDoneId, messageOf(item, text), {
              more: false,
              seenAt,
            }),
      );
    }
    if (owed.gaveUpAt !== undefined) return "under way" as const;
    const at = DateTime.formatIso(DateTime.makeUnsafe(now));
    const giveUp = (title: string) =>
      Effect.logInfo("A reply of the user got no answer", { threadId, title }).pipe(
        Effect.andThen(
          changeIn(threadId, (state) => withNoAnswer(state, entry.id, owed.itemId, title, at)),
        ),
      );
    // Once they were told anything, "no answer" would be wrong. The result still belongs to their
    // reply when it comes. For what they began themselves, its chat shows how their turn ended,
    // unless the work goes on after it.
    const isLimited = latest.status === "failed" && shell.lastErrorClass === "usage_limit";
    const endWith = (title: string) =>
      caller !== undefined
        ? Effect.succeed({ type: "hand over" as const, id: caller })
        : !isShown(entry) && !seenIn.isHandedOver && isTheirTurn && (isCaptain || !isLimited)
          ? forget
          : isShown(entry) && !isTold
            ? giveUp(title)
            : isOld
              ? forget
              : Effect.succeed("under way" as const);
    if (isLimited) {
      const goesOnAt =
        shell.limitRecovery?.autoResume === true ? Date.parse(shell.usageLimitResetAt ?? "") : NaN;
      if (!(goesOnAt - now < LIMIT_WAIT_MS)) {
        return yield* endWith(NO_ANSWER_LIMIT);
      }
      if (goesOnAt + GRACE_MS > now) return "later" as const;
    }
    const overFor =
      now -
      Math.max(
        DateTime.toEpochMillis(latest.completedAt ?? latest.requestedAt),
        owed.remindedAt === undefined ? 0 : Date.parse(owed.remindedAt),
      );
    if (overFor < GRACE_MS || (shell.activeRunId !== null && overFor < BUSY_MS)) {
      return "later" as const;
    }
    if (
      caller !== undefined ||
      owed.remindedAt !== undefined ||
      isPassedOn ||
      (!isShown(entry) && !isUnheard && isTheirTurn) ||
      (isReminded && heard.length === 0)
    ) {
      return yield* endWith(NO_ANSWER);
    }
    return { type: "ask" as const, id: latest.id };
  });

  type Owed = Effect.Success<ReturnType<typeof owedTo>>[number];

  /** Asks an agent once for all that the user still waits for after a turn, in one message. */
  const askFor = Effect.fnUntraced(function* (
    { shell }: Effect.Success<ReturnType<typeof readChat>>,
    runId: RunId,
    replies: ReadonlyArray<Owed>,
  ) {
    const { id: threadId } = shell;
    const words = (yield* wordsOf(threadId, replies)).map(({ wrote, reply }) => ({
      itemId: reply.itemId,
      wrote,
    }));
    const now = yield* DateTime.now;
    const at = DateTime.toEpochMillis(now);
    const isOver = yield* dispatch(
      shell.captain != null
        ? captainReminderMessage(
            { commandId: CommandId.make(`server:reply-unanswered:${runId}`), threadId, runId },
            words.map(({ wrote }) => ({ type: "reply", wrote })),
          )
        : reminderMessage(threadId, runId, words),
    ).pipe(
      Effect.as(true),
      Effect.catchCause((cause) => {
        const since = unreachable.get(threadId) ?? at;
        unreachable.set(threadId, since);
        return Effect.logWarning("could not ask for the answer to a reply", {
          threadId,
          cause,
        }).pipe(Effect.as(at - since > ASKED_FOR_MS));
      }),
    );
    if (!isOver) return;
    unreachable.delete(threadId);
    yield* changeIn(threadId, (state) =>
      replies.reduce(
        (left, { entry, owed }) =>
          withReminder(left, entry.id, owed.itemId, DateTime.formatIso(now)),
        state,
      ),
    );
  });

  /** Tells the agent that gave a thread its work what the user still waits for, in one message. */
  const handOver = Effect.fnUntraced(function* (
    shell: OrchestrationV2ThreadShell,
    caller: ThreadId,
    replies: ReadonlyArray<Owed>,
  ) {
    const words = yield* wordsOf(shell.id, replies);
    yield* dispatch(
      handOverMessage(
        caller,
        shell,
        words.map(({ wrote, reply }) => ({ itemId: reply.itemId, wrote })),
        replies.every(({ owed }) => owed.toldItemId !== undefined),
      ),
    );
    // Only now: one that could not be sent is tried again.
    yield* changeIn(shell.id, (state) =>
      replies.reduce((left, { entry, owed }) => withoutOwed(left, entry.id, owed.itemId), state),
    );
  });

  /** Goes through the replies in a chat that wait for an answer, once its work may be over. */
  const settle = Effect.fn("ReplyAnswers.settle")(function* (threadId: ThreadId, isSweep = false) {
    if ((yield* owedTo(threadId)).length === 0) return;
    yield* lock.withLock(
      threadId,
      Effect.gen(function* () {
        const shell = yield* threads.getThreadShell(threadId);
        if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
          underWay.delete(threadId);
          const owed = owedIn(yield* readIn(threadId), threadId);
          return yield* changeIn(threadId, (state) =>
            owed.reduce(
              (left, { entry, owed: { itemId } }) => withoutOwed(left, entry.id, itemId),
              state,
            ),
          );
        }
        // The end of its turn is looked at anyway.
        if (isSweep && shell.activeRunId !== null) return;
        const looks = [DateTime.formatIso(shell.updatedAt), shell.latestRunId, shell.activeRunId];
        const owed = yield* withoutNods(shell, yield* owedTo(threadId));
        if (owed.length === 0) return;
        const waitedFrom = (yield* Clock.currentTimeMillis) - OWED_FOR_MS;
        const key = [
          ...looks,
          ...owed.flatMap(({ reply, owed: { at } }) => [reply.itemId, Date.parse(at) < waitedFrom]),
        ].join(" ");
        if (underWay.get(threadId) === key) return;
        const chat = yield* readChat(shell, owed);
        const settleAll = Effect.fnUntraced(function* (some: typeof owed, isWeighed: boolean) {
          const outcomes = yield* Effect.forEach(some, (one) => settleOne(chat, one, isWeighed));
          const left = some.flatMap((one, index) => {
            const outcome = outcomes[index];
            return typeof outcome === "object" ? [{ outcome, one }] : [];
          });
          // One message for all that wait, and not one of them is lost under the name of another.
          for (const found of Map.groupBy(left, ({ outcome }) => outcome.id).values()) {
            // In the order in which they wrote them.
            const replies = found.map(({ one }) => one).toReversed();
            const [{ outcome }] = found as [(typeof found)[number]];
            yield* outcome.type === "ask"
              ? askFor(chat, outcome.id, replies)
              : handOver(shell, outcome.id, replies);
          }
          return outcomes;
        });
        const outcomes = yield* settleAll(owed, false);
        const again = new Set(
          owed.flatMap(({ reply }, index) => (outcomes[index] === "again" ? [reply.itemId] : [])),
        );
        if (again.size > 0) {
          // What was found just now is in the entries, so this ends.
          const left = (yield* owedTo(threadId)).filter(({ reply }) => again.has(reply.itemId));
          yield* settleAll(left, true);
          return;
        }
        if (outcomes.every((outcome) => outcome === "under way")) underWay.set(threadId, key);
        else underWay.delete(threadId);
      }),
    );
  });

  const safely =
    (what: string, threadId?: ThreadId) =>
    <A, F, R>(effect: Effect.Effect<A, F, R>) =>
      effect.pipe(
        Effect.asVoid,
        Effect.catchCause((cause) => Effect.logWarning(what, { threadId, cause })),
      );

  return {
    /** What an agent said, and the end of a turn. Waits for a model, so it must not hold up others. */
    follow: (event: OrchestrationV2DomainEvent) => {
      const { threadId } = event;
      if (event.type === "turn-item.updated") {
        const item = event.payload;
        return (item.type === "assistant_message" &&
          item.status === "completed" &&
          !item.streaming) ||
          (item.type === "dynamic_tool" && item.status === "completed" && isSaid(item))
          ? followMessage(item).pipe(safely("could not follow the answer to a reply", threadId))
          : Effect.void;
      }
      return event.type === "run.updated" && !LIVE.has(event.payload.status)
        ? settle(threadId).pipe(safely("could not settle the replies in a chat", threadId))
        : Effect.void;
    },
    /** Finds what no event tells of, as after a restart or a turn that failed. */
    sweep: Effect.gen(function* () {
      for (const threadId of yield* owingChats) {
        yield* settle(threadId, true).pipe(
          safely("could not settle the replies in a chat", threadId),
        );
      }
    }).pipe(safely("could not look for replies without an answer")),
    /** An answer they read as it came in is dealt with. */
    followSeen: Effect.fn("ReplyAnswers.followSeen")(
      function* ({ threadId, ids }: SeenMessages.Seen) {
        const now = yield* Clock.currentTimeMillis;
        const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
        const change = (state: Effect.Success<ReturnType<typeof readIn>>) =>
          withSeenAnswers(state, threadId, new Set(ids), iso(now - JUST_NOW_MS), iso(now));
        const state = yield* readIn(threadId);
        if (change(state) !== state) yield* changeIn(threadId, change);
      },
      (effect, { threadId }) =>
        effect.pipe(safely("could not take note of an answer that was seen", threadId)),
    ),
  };
});

export type ReplyAnswers = Effect.Success<ReturnType<typeof make>>;
