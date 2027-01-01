import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { repliesAnswered } from "../orchestration-v2/answerCheck.ts";
import { isOpenCaptainTask, requestTracer, workSentTo } from "../orchestration-v2/captain.ts";
import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as SeenMessages from "../push/SeenMessages.ts";
import * as AgentGroupStore from "./AgentGroupStore.ts";
import {
  type AgentGroup,
  isoTime,
  nameIn,
  owedIn,
  wakeMessageId,
  withAnswerPost,
  withHeldBack,
  withNoAnswer,
  withoutOwed,
  withReminder,
  withSeenAnswers,
} from "./agentGroups.ts";

type Engine = Pick<
  Orchestrator.OrchestratorV2["Service"],
  "dispatch" | "getThreadRecords" | "getThreadShell"
>;
type Post = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;
type Owed = ReturnType<typeof owedIn>[number];

const GRACE_MS = 60_000;
/** Nothing here knows what an agent in a linked environment does. Its own server asks it. */
const LINKED_MS = 2 * 60 * 60_000;
/** What the user reads as it comes in needs no notification. */
const JUST_NOW_MS = 60_000;
/** What is only kept to spare a second check. */
const REMEMBERED = 1_000;
/** How long what an agent promised can still come back under the reply. */
const OWED_FOR_MS = 3 * 24 * 60 * 60_000;
const NO_ANSWER = "It stopped before it answered you";

const LIVE: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const postedAt = (post: Post) => isoTime(DateTime.toEpochMillis(post.startedAt ?? post.updatedAt));
/** One that nothing has looked at yet. What came after the last answer is newer than that. */
const isUnweighed = ({ toldPostId, toldAt, heldBack }: Owed["owed"], post: Post): boolean =>
  heldBack?.includes(post.messageId) !== true &&
  post.messageId !== toldPostId &&
  postedAt(post) > (toldAt ?? "");
const isMentionIn = ({ mentions }: AgentGroup, id: MessageId) =>
  mentions.some(({ postId }) => postId === id);
const authorOf = (post: Post) => post.linkedSender?.threadId ?? post.senderThreadId;

/**
 * Brings what an agent answers the user in a group chat back to their Notifications, as
 * `ReplyAnswers` does in the agents' own chats: also without `@user`, but not for "on it" alone.
 */
export const make = Effect.fn("GroupAnswers.make")(function* (engine: Engine) {
  const store = yield* AgentGroupStore.AgentGroupStore;
  const seen = yield* SeenMessages.SeenMessages;
  const lock = yield* KeyedLock.make<string>();
  const checked = new Set<string>();

  const seenAtOf = ({ threadId, messageId }: Post, at: string) =>
    seen.at(threadId, messageId) >= Date.parse(at)
      ? Effect.map(DateTime.now, DateTime.formatIso)
      : Effect.undefined;

  const groupOf = (groupId: string) =>
    Effect.map(store.groups, (groups) => groups.find(({ id }) => id === groupId));
  /** A post is in the chat before it is in the group's books, which say whether it is a mention. */
  const recorded = (groupId: string) => store.inTurn(groupId)(Effect.void);

  /** Whether posts of an agent answer the user. False when no model can tell. */
  const weigh = Effect.fn("GroupAnswers.weigh")(function* (
    groupId: string,
    author: ThreadId,
    post: Post,
  ) {
    const at = postedAt(post);
    const { messageId: postId, text, threadId } = post;
    const group = yield* groupOf(groupId);
    if (group === undefined) return true;
    // It is in Notifications by itself, as the answer to what they wrote last.
    const isMention = isMentionIn(group, postId);
    const owed = owedIn(group, author).filter(
      ({ owed }) => owed.at < at && isUnweighed(owed, post),
    );
    const shell =
      owed.length === 0
        ? null
        : ((yield* engine.getThreadShell(author)) ?? (yield* engine.getThreadShell(threadId)));
    if (shell === null) return true;
    const found = yield* repliesAnswered(
      owed.map((one) => ({
        ...one,
        about: one.mention.title ?? one.mention.text,
        wrote: one.owed.text,
      })),
      text,
      shell.modelSelection,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logInfo("could not check whether a post answers the user", { cause }).pipe(
          Effect.as(undefined),
        ),
      ),
    );
    if (found === undefined) return false;
    const { answered, title } = found;
    const seenAt = yield* seenAtOf(post, at);
    const verdicts = new Map(answered.map(({ reply, more }) => [reply.owed.postId, more]));
    yield* store.change(groupId, (current) => {
      let isTold = isMention;
      return owed.reduce((left, { owed: { postId: replyId } }) => {
        const more = verdicts.get(replyId);
        // One post for several of them is one notification.
        if (more === undefined || (more && isTold)) {
          return withHeldBack(left, replyId, author, postId);
        }
        if (isTold) return withoutOwed(left, replyId, author);
        isTold = true;
        return withAnswerPost(left, replyId, author, { postId, text, title, at }, { more, seenAt });
      }, current);
    });
    return true;
  });

  /** A post of an agent that the user waits to hear from. */
  const follow = Effect.fn("GroupAnswers.follow")(function* (groupId: string, post: Post) {
    const author = authorOf(post);
    if (author === undefined || checked.has(post.messageId)) return;
    const group = yield* groupOf(groupId);
    if (group === undefined || owedIn(group, author).length === 0) return;
    if (checked.size > REMEMBERED) checked.clear();
    checked.add(post.messageId);
    yield* recorded(groupId);
    const isJudged = yield* lock.withLock(groupId, weigh(groupId, author, post));
    if (isJudged || group.mentions.every(({ by }) => by.environmentId === undefined)) return;
    // Nothing here sees the turn of an agent elsewhere end. Better one alert too many.
    const at = postedAt(post);
    const { messageId: postId, text } = post;
    yield* store.change(groupId, (current) => {
      const [owing] = owedIn(current, author).filter(
        ({ mention, owed }) => mention.by.environmentId !== undefined && owed.at < at,
      );
      return owing === undefined || isMentionIn(current, postId)
        ? current
        : withAnswerPost(current, owing.owed.postId, author, { postId, text, at }, { more: true });
    });
  });

  const remind = (group: AgentGroup, author: ThreadId, { postId, text }: Owed["owed"]) =>
    engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:group-unanswered:${postId}:${author}`),
      threadId: author,
      messageId: MessageId.make(`message:group-unanswered:${postId}:${author}`),
      text: `[T3 Code: the user wrote to you in the group chat ${JSON.stringify(group.name)} (${group.id}), and your turn ended without an answer there. They wrote: ${JSON.stringify(text)} Do what it asks if that is still to be done, and answer them there now with \`t3_group_post\`, in full: T3 Code brings that post to their Notifications.]`,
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

  /** What its author did since the user wrote, or undefined while it is at it. */
  const workOf = Effect.fnUntraced(function* (
    group: AgentGroup,
    shell: OrchestrationV2ThreadShell,
    { mention, owed }: Owed,
  ) {
    const handle = nameIn(group, shell.id) ?? mention.by.handle;
    const wakes = [
      wakeMessageId(0, group, owed.postId, handle),
      `message:group-unanswered:${owed.postId}:${shell.id}`,
    ];
    const { messages, runs, subagents } = yield* engine.getThreadRecords(
      shell.id,
      ["messages", "runs", "subagents"],
      { messageIds: wakes.map((id) => MessageId.make(id)) },
    );
    const own = runs.filter(({ id }) => messages.some(({ runId }) => runId === id));
    const since = Math.min(...own.map(({ ordinal }) => ordinal));
    const isCaptain = shell.captain != null;
    const later = runs.filter(({ ordinal }) => ordinal >= since);
    const { turnItems: causes } = yield* engine.getThreadRecords(shell.id, ["turnItems"], {
      turnItemRunIds: isCaptain ? later.map(({ id }) => id) : [],
      turnItemTypes: ["user_message", "notification", "dynamic_tool"],
    });
    const sentTo = workSentTo(causes);
    const origins = new Set(own.map(({ id }) => id));
    const requestsOf = requestTracer({
      runs: later,
      tasks: subagents,
      items: causes,
      requests: origins,
      sentTo,
    });
    // A captain is busy with much else, and any other chat goes on with the same thing.
    const isFor = (runId: RunId | null | undefined) =>
      !isCaptain || !requestsOf(runId).isDisjointFrom(origins);
    const related = later.filter(({ id }) => isFor(id));
    const last = related.toSorted((left, right) => left.ordinal - right.ordinal).at(-1);
    const { turnItems } = yield* engine.getThreadRecords(shell.id, ["turnItems"], {
      turnItemRunIds: last === undefined ? [] : [last.id],
      turnItemTypes: ["run_interrupt_request"],
    });
    return {
      isLive: related.some(({ status }) => LIVE.has(status)),
      isOpen:
        shell.pendingRuntimeRequest !== null ||
        subagents.some(
          (task) =>
            isOpenCaptainTask(task) && [task.runId, ...sentTo(task.childThreadId)].some(isFor),
        ) ||
        (shell.pendingBackgroundTasks ?? []).some(
          ({ awaited, kind, runId }) => (awaited === true || kind === "subagent") && isFor(runId),
        ),
      isStopped: turnItems.some(
        (item) =>
          item.type === "run_interrupt_request" &&
          item.status === "completed" &&
          item.stoppedBy === undefined,
      ),
      overAt: DateTime.toEpochMillis(
        last?.completedAt ?? last?.requestedAt ?? DateTime.makeUnsafe(owed.at),
      ),
    };
  });

  const settle = Effect.fn("GroupAnswers.settle")(function* (
    group: AgentGroup,
    one: Owed,
    isWeighed = false,
  ) {
    const { mention, owed } = one;
    const { threadId: author, environmentId } = mention.by;
    const change = (edit: (current: AgentGroup) => AgentGroup) => store.change(group.id, edit);
    const forget = change((current) => withoutOwed(current, owed.postId, author));
    const now = yield* Clock.currentTimeMillis;
    const { turnItems } = yield* engine.getThreadRecords(group.threadId, ["turnItems"], {
      turnItemTypes: ["user_message"],
    });
    const posts = turnItems.filter(
      (item): item is Post =>
        item.type === "user_message" && authorOf(item) === author && postedAt(item) > owed.at,
    );
    // "No answer" would be wrong then. The result still belongs to their reply when it comes.
    const isTold =
      posts.length > 0 ||
      group.mentions.some(
        ({ updatedAt, owed: other }) => updatedAt > owed.at && other?.gaveUpAt === undefined,
      );
    const giveUp = isTold
      ? now - Date.parse(owed.at) > OWED_FOR_MS
        ? forget
        : Effect.void
      : owed.gaveUpAt === undefined
        ? change((current) => withNoAnswer(current, owed.postId, author, NO_ANSWER, isoTime(now)))
        : Effect.void;
    const shell = environmentId === undefined ? yield* engine.getThreadShell(author) : undefined;
    if (shell === null || (shell && (shell.deletedAt !== null || shell.archivedAt !== null))) {
      return yield* giveUp;
    }
    if (shell === undefined) {
      return now - Date.parse(owed.at) > LINKED_MS && owed.toldPostId === undefined
        ? yield* giveUp
        : undefined;
    }
    const { isLive, isOpen, isStopped, overAt } = yield* workOf(group, shell, one);
    if (isLive || isOpen) return;
    const unweighed = posts.filter((post) => isUnweighed(owed, post));
    if (unweighed.length > 0 && !isWeighed) {
      yield* recorded(group.id);
      for (const post of unweighed) yield* weigh(group.id, author, post);
      return "again" as const;
    }
    const { remindedAt: askedAt, toldPostId } = owed;
    const post =
      unweighed.at(-1) ??
      // Asked for the answer, it says something else than a model would take for one.
      (askedAt === undefined || toldPostId !== undefined
        ? undefined
        : posts.findLast((post) => postedAt(post) > askedAt));
    if (toldPostId !== undefined && (post === undefined || post.messageId === toldPostId)) {
      return yield* forget;
    }
    if (post !== undefined) {
      if (isMentionIn(group, post.messageId)) return yield* forget;
      const at = postedAt(post);
      const { messageId: postId, text } = post;
      const seenAt = yield* seenAtOf(post, at);
      return yield* change((current) =>
        withAnswerPost(current, owed.postId, author, { postId, text, at }, { more: false, seenAt }),
      );
    }
    if (isStopped) return yield* forget;
    const remindedAt = owed.remindedAt === undefined ? 0 : Date.parse(owed.remindedAt);
    if (owed.gaveUpAt !== undefined || now - Math.max(overAt, remindedAt) < GRACE_MS) return;
    if (remindedAt > 0) return yield* giveUp;
    yield* change((current) => withReminder(current, owed.postId, author, isoTime(now)));
    yield* remind(group, author, owed);
  });

  return {
    follow,
    /** An answer they read as it came in is dealt with. */
    followSeen: Effect.fn("GroupAnswers.followSeen")(function* ({
      threadId,
      ids,
    }: SeenMessages.Seen) {
      const group = (yield* store.groups).find((candidate) => candidate.threadId === threadId);
      if (group === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const change = (current: AgentGroup) =>
        withSeenAnswers(current, new Set(ids), isoTime(now - JUST_NOW_MS), isoTime(now));
      if (change(group) !== group) yield* store.change(group.id, change);
    }),
    /** Finds the replies whose agent ended its turn, whatever became of it. */
    sweep: Effect.gen(function* () {
      for (const { id } of yield* store.groups) {
        yield* lock
          .withLock(
            id,
            Effect.gen(function* () {
              const group = (yield* store.groups).find((candidate) => candidate.id === id);
              if (group === undefined) return;
              for (const one of owedIn(group)) {
                if ((yield* settle(group, one)) !== "again") continue;
                // What was found just now is in the group's books.
                const current = yield* groupOf(id);
                const left =
                  current &&
                  owedIn(current, one.mention.by.threadId).find(
                    ({ owed }) => owed.postId === one.owed.postId,
                  );
                if (left) yield* settle(current, left, true);
              }
            }),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not settle the user's replies in a group", { cause }),
            ),
          );
      }
    }),
  };
});
