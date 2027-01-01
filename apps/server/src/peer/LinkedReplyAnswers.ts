import {
  CommandId,
  MessageId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { wordsBesideQuotes } from "@t3tools/shared/assistantCitations";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { withCurrentProductName } from "@t3tools/shared/productName";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { isReplyFromHome } from "../agentGroups/AgentGroupPosts.ts";
import { asksNothing, repliesAnswered } from "../orchestration-v2/answerCheck.ts";
import { isOpenCaptainTask, isSaid } from "../orchestration-v2/captain.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { answerTurns } from "../topicProjects/answerTurns.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as LinkedMentions from "./LinkedMentions.ts";
import { threadHome } from "./threadHome.ts";

type UserPost = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

const hasMention = Schema.is(Schema.Struct({ mention: Schema.Struct({}) }));

/** What the user wrote to this agent in the chat they have with it on their own server. */
const isFromUser = (item: OrchestrationV2TurnItem): item is UserPost =>
  item.type === "user_message" &&
  item.linkedSender === undefined &&
  item.senderThreadId === undefined &&
  isReplyFromHome(withCurrentProductName(item.text));

/** Their own words, without what T3 Code puts around them. */
const withoutNotes = (text: string) =>
  text
    .split("\n\n")
    .filter((part) => !(part.startsWith("[") && part.endsWith("]")))
    .join("\n\n");

/** What the agent said to them without a mention, which only its own chat shows. */
const saidIn = (item: OrchestrationV2TurnItem): string | undefined => {
  if (item.type === "dynamic_tool") {
    return item.status === "completed" ? sentMessageFromToolItem(item) : undefined;
  }
  return item.type === "assistant_message" && !item.streaming && item.text.trim() !== ""
    ? item.text
    : undefined;
};

/** The last few things it said, of which the latest that answers goes home. */
const READ_BACK = 4;
/** What they wrote longer ago than this, in milliseconds, waits for nothing any more. */
const WAITS_FOR = 3 * 24 * 60 * 60_000;

/** What was sent for a reply, by the message it came in. The mention's key tells it after a restart. */
const keyOf = (replyId: MessageId, itemId: TurnItemId, more: boolean) =>
  `reply:${replyId}:${itemId}${more ? ":part" : ""}`;
const sentFor = (keys: ReadonlyArray<string>, replyId: MessageId) => {
  const own = `reply:${replyId}`;
  const sent = keys.filter((key) => key === own || key.startsWith(`${own}:`));
  const last = sent.at(-1);
  return last === undefined
    ? undefined
    : {
        itemId: last.slice(own.length + 1).replace(/:part$/, ""),
        more: last.endsWith(":part"),
        count: sent.length,
      };
};

/**
 * A thread that works for one in a linked environment reaches its user only with a mention. When
 * they wrote back and its turn ends without one, its answer goes there, and never its report. All
 * they wrote since their last whole answer counts as one.
 */
export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const mentions = yield* LinkedMentions.LinkedMentions;
  const lock = yield* KeyedLock.make<ThreadId>();
  /** The turn that was looked at last, with nothing to send. */
  const heldBack = new Map<ThreadId, string>();

  const answerHome = Effect.fn("LinkedReplyAnswers.answerHome")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null || shell.activeRunId !== null || shell.pendingRuntimeRequest !== null) {
      return;
    }
    const home = yield* threadHome(threads, threadId);
    if (home === undefined || home.environmentId === (yield* environment.getEnvironmentId)) return;
    const { turnItems, runs, subagents } = yield* threads.getThreadRecords(
      threadId,
      ["turnItems", "runs", "subagents"],
      {
        turnItemTypes: [
          "user_message",
          "notification",
          "assistant_message",
          "dynamic_tool",
          "run_interrupt_request",
        ],
      },
    );
    const items = turnItems.toSorted((left, right) => left.ordinal - right.ordinal);
    const keys = yield* mentions.sentBy(threadId);
    const mentionedAt =
      items.findLast(
        (item) => item.type === "dynamic_tool" && isSaid(item) && hasMention(item.input),
      )?.ordinal ?? 0;
    const posts = items.filter(isFromUser).filter(({ ordinal }) => ordinal > mentionedAt);
    if (posts.at(-1)?.status !== "completed") return;
    const answeredAt = posts.findLast(({ messageId }) => sentFor(keys, messageId)?.more === false);
    const waitsFrom = (yield* Clock.currentTimeMillis) - WAITS_FOR;
    const waiting = posts.flatMap((post) => {
      const words = wordsBesideQuotes(post.text);
      return post.status !== "completed" ||
        post.ordinal <= (answeredAt?.ordinal ?? 0) ||
        DateTime.toEpochMillis(post.updatedAt) < waitsFrom ||
        asksNothing(withoutNotes(words))
        ? []
        : [{ ...post, words }];
    });
    const [first] = waiting;
    const wrote = waiting.at(-1);
    if (first === undefined || wrote === undefined) return;
    const wroteText = waiting.map(({ words }) => words).join("\n\n");
    const since = items.filter(({ ordinal }) => ordinal > first.ordinal);
    const before = waiting.flatMap(({ messageId }) => sentFor(keys, messageId) ?? []).at(-1);
    // What a turn wrote before it was cut off is half an answer.
    const completed = new Set(
      runs.flatMap(({ id, status }) => (status === "completed" ? [id] : [])),
    );
    const from = before === undefined ? -1 : since.findIndex(({ id }) => id === before.itemId);
    const reminderId = MessageId.make(`message:linked-reply-unanswered:${wrote.messageId}`);
    const { canAnswer } = answerTurns({
      runs,
      items,
      isReport: true,
      isFromUser,
      isReminder: (id) => id === reminderId,
    });
    const words = since.slice(from + 1).flatMap((item) => {
      const text = saidIn(item);
      return text === undefined || (item.type !== "dynamic_tool" && !completed.has(item.runId!))
        ? []
        : [
            {
              itemId: item.id,
              runId: item.runId,
              isSent: item.type === "dynamic_tool",
              text,
              canAnswer: waiting.some(({ id }) => canAnswer(item, id)),
            },
          ];
    });
    const said = words.flatMap(({ canAnswer: isHeard, ...one }) => (isHeard ? [one] : []));
    const isOpen =
      subagents.some(isOpenCaptainTask) ||
      (shell.pendingBackgroundTasks ?? []).some(
        ({ awaited, kind }) => awaited === true || kind === "subagent",
      );
    // Its message is kept as a notification, which no longer says which one it is.
    const reminder = runs.find(({ userMessageId }) => userMessageId === reminderId);
    const last = said.at(-1);
    const looked = `${wrote.messageId} ${words.at(-1)?.itemId} ${isOpen}`;
    if (heldBack.get(threadId) === looked) return;
    const lastRun = Math.max(...runs.map(({ ordinal }) => ordinal));
    const ordinalOf = (runId: RunId | null) => runs.find(({ id }) => id === runId)?.ordinal ?? 0;
    const judge = (text: string) =>
      repliesAnswered(
        [{ about: shell.title, wrote: wroteText }],
        text,
        shell.modelSelection,
        true,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logInfo("could not check whether a message answers a reply", {
            threadId,
            cause,
          }).pipe(Effect.as(undefined)),
        ),
      );
    const found = new Array<
      (typeof said)[number] & { title?: string | undefined; more: boolean }
    >();
    for (const one of said.slice(-READ_BACK).toReversed()) {
      // Each message that it sent them is for them. Of its other words, only the latest.
      if (!one.isSent && found.length > 0) continue;
      const verdict = yield* judge(one.text);
      const [answered] = verdict?.answered ?? [];
      const isLast = ordinalOf(one.runId) === lastRun;
      if (answered !== undefined) found.unshift({ ...one, title: verdict?.title, ...answered });
      // No model can tell. What it wrote before it went on working can be "on it".
      else if (verdict === undefined && !isOpen && (one.isSent || isLast)) {
        found.unshift({ ...one, more: !isLast });
      }
    }
    // Asked for the answer, it says something else than a model would take for one.
    if (found.length === 0 && !isOpen && last !== undefined && reminder !== undefined) {
      if (ordinalOf(last.runId) >= reminder.ordinal) found.push({ ...last, more: false });
    }
    const newest = found.at(-1);
    let answer = newest;
    if (newest !== undefined && found.length > 1) {
      // Several parts are one notification.
      const text = found.map((one) => one.text).join("\n\n");
      const whole = yield* judge(text);
      const more = whole?.answered[0]?.more ?? found.every((one) => one.more);
      answer = { ...newest, text, title: whole?.title, more };
    }
    if (answer !== undefined) {
      const { itemId, text, title } = answer;
      // One that always promises more must not go on for ever.
      const more = answer.more && (before?.count ?? 0) < waiting.length;
      yield* mentions.send({
        key: keyOf(wrote.messageId, itemId, more),
        home: home.environmentId,
        worksFor: home.threadId,
        task: home.task.id,
        ...(home.task.linkSession === undefined ? {} : { linkSession: home.task.linkSession }),
        sender: { threadId, title: shell.title },
        ...(title === undefined ? {} : { title }),
        text,
      });
      return;
    }
    heldBack.set(threadId, looked);
    if (
      isOpen ||
      // What it wrote since the first part may hold the rest.
      (sentFor(keys, wrote.messageId) !== undefined && words.length === said.length) ||
      reminder !== undefined ||
      since.some(
        (item) =>
          item.type === "run_interrupt_request" &&
          item.status === "completed" &&
          item.stoppedBy === undefined,
      )
    ) {
      return;
    }
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:linked-reply-unanswered:${wrote.messageId}`),
      threadId,
      messageId: reminderId,
      text: "[T3 Code: the user wrote to you, and your turn ended without an answer to them. Do what it asks if that is still to be done, and answer them now with `send_to_user` and `mention`.]",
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
  });

  return {
    answerHome: (threadId: ThreadId) =>
      lock
        .withLock(threadId, answerHome(threadId))
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not pass on an answer to the user", { threadId, cause }),
          ),
        ),
  };
});

const GOES_ON_WITHIN = "1 minute";

const isOver = (
  event: OrchestrationV2DomainEvent,
): event is Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }> =>
  event.type === "run.updated" &&
  ["completed", "failed", "interrupted"].includes(event.payload.status);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const { answerHome } = yield* make;
    yield* forkParked(
      Stream.runForEach(
        threads.streamReactorEvents("lifecycle").pipe(Stream.filter(isOver)),
        (event) =>
          answerHome(event.threadId).pipe(
            // One that was cut off may go on by itself.
            Effect.delay(event.payload.status === "completed" ? 0 : GOES_ON_WITHIN),
            // The other machine can take its time.
            Effect.forkScoped,
          ),
      ),
    );
    // Turns that a restart cut off, or whose end nobody heard.
    yield* forkParked(
      Effect.gen(function* () {
        yield* Effect.sleep(GOES_ON_WITHIN);
        const index = yield* threads.listActiveShellIndex();
        for (const { id, delegatedFrom } of index) {
          if (delegatedFrom != null) yield* answerHome(id);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not look for answers to pass on", { cause }),
        ),
      ),
    );
  }),
);
