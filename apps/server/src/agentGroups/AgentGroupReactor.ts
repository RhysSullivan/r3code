import {
  CommandId,
  type EnvironmentId,
  type MessageId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ResponseContextRecord, ThreadContextRecord } from "@t3tools/contracts/composerContext";
import { collectAssistantCitations, wordsBesideQuotes } from "@t3tools/shared/assistantCitations";
import { threadLinkRefs } from "@t3tools/shared/threadLinks";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { answeredAmong } from "../orchestration-v2/answerCheck.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import { recordPost, sendOwed } from "./AgentGroupPosts.ts";
import * as AgentGroupStore from "./AgentGroupStore.ts";
import * as GroupAnswers from "./groupAnswers.ts";
import * as SeenMessages from "../push/SeenMessages.ts";
import {
  type AgentGroup,
  cannotJoin,
  DEFAULT_IDLE_CLOSE_HOURS,
  isoTime,
  isCollectedPost,
  isRecorded,
  meantBy,
  mentionedMembers,
  postDepth,
  reopened,
  withAnswered,
  withMember,
} from "./agentGroups.ts";

type Engine = Pick<
  Orchestrator.OrchestratorV2["Service"],
  "dispatch" | "getThreadRecords" | "getThreadShell" | "streamReactorEvents"
>;
type UserMessage = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

/** How soon a linked environment that answers again hears of mentions it missed. */
const SEND_OWED_EVERY = "10 seconds";

const isThreadRecord = Schema.is(ThreadContextRecord);
const isResponseRecord = Schema.is(ResponseContextRecord);

const groupWith = (threadId: ThreadId) =>
  AgentGroupStore.AgentGroupStore.pipe(
    Effect.flatMap((store) => store.groups),
    Effect.map((groups) => groups.find((group) => group.threadId === threadId)),
  );

/** The posts of this group that a message quotes. */
const quotedPosts = (environmentId: EnvironmentId, item: UserMessage) =>
  [
    ...collectAssistantCitations(item.text).map(({ citation }) => citation),
    ...(item.context?.records ?? []).filter(isResponseRecord).map(({ citation }) => citation),
  ].flatMap((quote) =>
    quote.environmentId === environmentId && quote.threadId === item.threadId
      ? [quote.messageId]
      : [],
  );

interface Author {
  readonly threadId: ThreadId;
  readonly title: string;
  /** For one in a linked environment. */
  readonly environmentId?: EnvironmentId;
}

/** Who wrote them. The user's reply is for them, named or not. */
const authorsOf = Effect.fn("AgentGroups.authorsOf")(function* (
  engine: Engine,
  groupThreadId: ThreadId,
  messageIds: ReadonlyArray<MessageId>,
) {
  if (messageIds.length === 0) return [];
  const { messages } = yield* engine.getThreadRecords(groupThreadId, ["messages"], { messageIds });
  return messages.flatMap(({ linkedSender, senderThreadId }): ReadonlyArray<Author> => {
    if (linkedSender !== undefined) {
      const { environmentId, threadId, title } = linkedSender;
      return [{ environmentId, threadId, title }];
    }
    return senderThreadId === undefined ? [] : [{ threadId: senderThreadId, title: "" }];
  });
});

/**
 * Picking a chat from the @ menu mentions it as its handle does, and brings it in. Only for the
 * user: an agent that links a chat in a private group must not open the group to it.
 */
const pickedThreads = (group: AgentGroup, environmentId: EnvironmentId, item: UserMessage) =>
  [
    ...threadLinkRefs(item.text, environmentId),
    ...(item.context?.records ?? []).filter(isThreadRecord),
  ].filter(
    (ref) =>
      ref.environmentId === environmentId ||
      group.members.some(
        (member) => member.environmentId === ref.environmentId && member.threadId === ref.threadId,
      ),
  );

/**
 * Counts what is in a group's chat but not in its books: what the user writes there, and what an
 * agent posted just before T3 Code stopped.
 */
const takePost = Effect.fn("AgentGroups.takePost")(function* (
  engine: Engine,
  environmentId: EnvironmentId,
  item: UserMessage,
) {
  const store = yield* AgentGroupStore.AgentGroupStore;
  const group = yield* groupWith(item.threadId);
  if (group === undefined || isRecorded(group, item.messageId)) return;
  if (isCollectedPost(item.messageId)) return;
  // Written just before the switch went off: it waits until groups are on again.
  if (!(yield* store.enabled)) return;
  const shellOf = (threadId: ThreadId) =>
    engine.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  const byUser = item.createdBy === "user";
  const picked = byUser ? pickedThreads(group, environmentId, item) : [];
  const quotes = byUser ? quotedPosts(environmentId, item) : [];
  const meant = byUser
    ? meantBy(group, {
        text: item.text,
        quotes,
        mentions: new Set(picked.map(({ threadId }) => threadId)),
      })
    : [];
  const authors = byUser ? yield* authorsOf(engine, item.threadId, meant) : [];
  const away = authors.filter((author) => author.environmentId !== undefined);
  const linked: ReadonlyArray<{ readonly threadId: ThreadId }> = byUser
    ? [...picked, ...authors, ...(group.lineOf === undefined ? [] : [{ threadId: group.lineOf }])]
    : [];
  if (byUser) {
    const shells = yield* Effect.forEach(linked, ({ threadId }) => shellOf(threadId));
    yield* store.change(group.id, (current) =>
      shells.reduce<AgentGroup>(
        (all, shell) =>
          shell === null || cannotJoin(shell) !== undefined ? all : withMember(all, shell),
        away.reduce<AgentGroup>(
          (all, { threadId, ...author }) => withMember(all, { ...author, id: threadId }),
          reopened(current),
        ),
      ),
    );
    // The user writing in a closed group opens it again.
    if (group.closedAt !== undefined) {
      yield* engine
        .dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make(`server:group-reopen:${item.messageId}`),
          threadId: group.threadId,
          reason: "user",
        })
        .pipe(Effect.ignore);
    }
  }
  const poster = item.senderThreadId === undefined ? null : yield* shellOf(item.senderThreadId);
  yield* recordPost(
    group.id,
    {
      id: item.messageId,
      text: item.text,
      author: byUser
        ? undefined
        : (item.linkedSender?.threadId ?? item.senderThreadId ?? group.threadId),
      at: DateTime.toEpochMillis(item.startedAt ?? item.updatedAt),
      quotes: new Set(quotes),
      mentions: new Set(linked.map(({ threadId }) => threadId)),
      attachments: item.attachments,
      context: item.context,
      depth: byUser ? 0 : postDepth(item.messageId),
      sender:
        poster === null ? undefined : { environmentId, threadId: poster.id, title: poster.title },
    },
    {
      ...(poster === null
        ? {}
        : {
            limits: { runtimeMode: poster.runtimeMode, interactionMode: poster.interactionMode },
          }),
      dispatch: engine.dispatch,
      // After a restart the author's own limits are unknown, so its mentions wait to be read. A
      // linked environment checks for itself, by the modes a poster here has now.
      refusal: (member) =>
        byUser
          ? member.environmentId === undefined
            ? Effect.map(shellOf(member.threadId), cannotJoin)
            : Effect.undefined
          : Effect.succeed(
              poster !== null && member.environmentId !== undefined
                ? undefined
                : "T3 Code restarted while it was posted",
            ),
    },
  );
});

/** Settles the questions of agents that the user just answered in a group without quoting them. */
const settleAnswered = Effect.fn("AgentGroups.settleAnswered")(function* (
  engine: Engine,
  environmentId: EnvironmentId,
  item: UserMessage,
) {
  const store = yield* AgentGroupStore.AgentGroupStore;
  const group = yield* groupWith(item.threadId);
  if (group === undefined || quotedPosts(environmentId, item).length > 0) return;
  const at = isoTime(DateTime.toEpochMillis(item.startedAt ?? item.updatedAt));
  const post = {
    text: item.text,
    quotes: [],
    mentions: new Set(pickedThreads(group, environmentId, item).map(({ threadId }) => threadId)),
  };
  const meant = new Set(meantBy(group, post, true));
  const named = new Set(
    mentionedMembers(group.members, { ...post, author: undefined }).map(({ threadId }) => threadId),
  );
  const open = group.mentions.filter(
    ({ postId, updatedAt }) => meant.has(postId) && updatedAt < at,
  );
  const [first] = open;
  if (first === undefined) return;
  const { turnItems } = yield* engine.getThreadRecords(group.threadId, ["turnItems"], {
    turnItemTypes: ["user_message"],
  });
  // One in a linked environment has no shell here, and any small model can tell.
  const shell = yield* engine.getThreadShell(
    first.by.environmentId === undefined ? first.by.threadId : group.threadId,
  );
  if (shell === null) return;
  const answered = yield* answeredAmong(
    {
      questions: open.map(({ postId, title, text, updatedAt }) => ({
        postId,
        at: updatedAt,
        text: [title, text].filter(Boolean).join("\n\n"),
      })),
      said: turnItems.flatMap((post) => {
        const postedAt = isoTime(DateTime.toEpochMillis(post.startedAt ?? post.updatedAt));
        return post.type !== "user_message" ||
          post.id === item.id ||
          postedAt < first.updatedAt ||
          open.some(({ postId }) => postId === post.messageId)
          ? []
          : [{ by: post.createdBy === "user" ? "user" : "agent", text: post.text, at: postedAt }];
      }),
      // Whom it names does not change what it says.
      wrote: { text: item.text.replace(/(?<![\w@/.-])@[a-z0-9][a-z0-9-]*[\s,:]*/giu, ""), at },
    },
    shell.modelSelection,
  );
  if (answered.length === 0) return;
  const postIds = new Set(answered.map(({ postId }) => postId));
  yield* store.change(group.id, (current) =>
    withAnswered(
      current,
      postIds,
      { postId: item.messageId, text: wordsBesideQuotes(item.text), at },
      named,
    ),
  );
});

/** Passes on what the user writes in a group's chat, and closes groups nobody uses. */
export const followAgentGroups = Effect.fn("AgentGroups.follow")(function* (
  engine: Engine,
  environmentId: EnvironmentId,
) {
  const store = yield* AgentGroupStore.AgentGroupStore;
  const idleMs =
    3_600_000 *
    (yield* Config.Number("T3CODE_AGENT_GROUP_IDLE_HOURS").pipe(
      Config.withDefault(DEFAULT_IDLE_CLOSE_HOURS),
      Effect.orElseSucceed(() => DEFAULT_IDLE_CLOSE_HOURS),
    ));

  const closeIdle = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const { id, threadId, lastPostAt, closedAt, mentions } of yield* store.groups) {
      if (closedAt !== undefined || lastPostAt > now - idleMs) continue;
      // An agent there still waits for the user.
      if (mentions.some(({ waits, settledAt }) => waits === true && settledAt === undefined)) {
        continue;
      }
      yield* store.inTurn(id)(
        Effect.gen(function* () {
          const group = yield* store.change(id, (current) =>
            current.closedAt === undefined && current.lastPostAt <= now - idleMs
              ? { ...current, closedAt: now, closedBecause: "idle" }
              : current,
          );
          if (group?.closedAt !== now) return;
          yield* engine
            .dispatch({
              type: "thread.settle",
              commandId: CommandId.make(`server:group-close:${id}:${now}`),
              threadId,
            })
            .pipe(Effect.ignore);
        }),
      );
    }
  });

  const catchUp = Effect.gen(function* () {
    for (const group of yield* store.groups) {
      const shell = yield* engine
        .getThreadShell(group.threadId)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (shell === undefined) continue;
      if (shell === null || shell.deletedAt !== null) {
        yield* store.remove(group.id);
        continue;
      }
      if (DateTime.toEpochMillis(shell.updatedAt) <= group.lastPostAt) continue;
      const { turnItems } = yield* engine.getThreadRecords(group.threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
      });
      const posts = turnItems.filter((item) => item.type === "user_message");
      // Whatever is missing came after the oldest post the group remembers. Earlier ones were
      // counted too, but it has forgotten them, and counting them again would wake agents again.
      const oldest = posts.findIndex(({ messageId }) => isRecorded(group, messageId));
      yield* Effect.forEach(
        posts.slice(Math.max(0, oldest)),
        (item) => store.inTurn(group.id)(takePost(engine, environmentId, item)),
        { discard: true },
      );
    }
  }).pipe(
    Effect.as(true),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not catch up on groups; trying again", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );

  /** Sends what groups owe members in linked environments, each environment on its own. */
  const sendAllOwed = Effect.gen(function* () {
    if (!(yield* store.enabled)) return;
    const owed = (yield* store.groups).flatMap(({ id, owed: messages = [] }) =>
      messages.map(({ environmentId, key }) => ({ environmentId, id, key })),
    );
    yield* Effect.forEach(
      Map.groupBy(owed, ({ environmentId }) => environmentId).values(),
      Effect.fnUntraced(function* (messages) {
        for (const { id, key } of messages) {
          // A machine that does not answer will not take the next message either.
          if ((yield* sendOwed(id, key)) === "away") return;
        }
      }),
      { concurrency: "unbounded", discard: true },
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not wake linked members of groups", { cause }),
    ),
  );

  /** Looks when a group changed, and while something is owed every few seconds. */
  const keepSendingOwed = Effect.gen(function* () {
    const changed = yield* Queue.sliding<void>(1);
    yield* store.changes.pipe(
      Stream.runForEach(() => Queue.offer(changed, undefined)),
      Effect.forkScoped,
    );
    for (;;) {
      yield* sendAllOwed;
      const isOwed = (yield* store.groups).some(({ owed }) => owed !== undefined);
      yield* isOwed ? Effect.sleep(SEND_OWED_EVERY) : Queue.take(changed);
    }
  });

  const seen = yield* SeenMessages.SeenMessages;
  const answers = yield* GroupAnswers.make(engine);

  let hasCaughtUp = false;
  const upkeep = Effect.gen(function* () {
    if (!(yield* store.enabled)) {
      hasCaughtUp = false;
      return;
    }
    if (!hasCaughtUp) hasCaughtUp = yield* catchUp;
    yield* closeIdle;
    yield* answers.sweep;
  });

  /** What the user does to a group's chat, from its own menus, holds for the group. */
  const follow = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const group = yield* groupWith(event.threadId);
    if (group === undefined) return;
    if (event.type === "turn-item.updated") {
      const item = event.payload;
      if (item.type !== "user_message") return;
      if (item.createdBy !== "user") {
        yield* answers.follow(group.id, item).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not follow what a group answers the user", { cause }),
          ),
          Effect.forkScoped,
        );
        return;
      }
      const isNew = !isRecorded(group, item.messageId);
      yield* store.inTurn(group.id)(takePost(engine, environmentId, item));
      if (!isNew || !(yield* store.enabled)) return;
      // A model can take a while, which must not hold up the next post.
      yield* settleAnswered(engine, environmentId, item).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not check whether a post answers a question", { cause }),
        ),
        Effect.forkScoped,
      );
    } else if (event.type === "thread.deleted") {
      yield* store.remove(group.id);
    } else if (event.type === "thread.settled" || event.type === "thread.archived") {
      const now = yield* Clock.currentTimeMillis;
      yield* store.change(group.id, (current) =>
        current.closedAt === undefined
          ? { ...current, closedAt: now, closedBecause: "closed" }
          : current,
      );
    } else if (event.type === "thread.unsettled" && group.closedAt !== undefined) {
      const now = yield* Clock.currentTimeMillis;
      // It counts as used now, or it would close again at once.
      yield* store.change(group.id, (current) => ({ ...reopened(current), lastPostAt: now }));
    } else if (event.type === "thread.metadata-updated" && event.payload.title !== group.name) {
      yield* store.change(group.id, (current) => ({ ...current, name: event.payload.title }));
    }
  });

  yield* Effect.all(
    [
      Stream.runForEach(engine.streamReactorEvents("withTurnItems"), (event) =>
        follow(event).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not follow a group chat", { cause }),
          ),
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("agent group event stream failed", { cause }),
        ),
      ),
      upkeep.pipe(Effect.repeat(Schedule.spaced("1 minute"))),
      keepSendingOwed,
      Stream.runForEach(seen.changes, (one) =>
        answers
          .followSeen(one)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not take note of what was seen in a group", { cause }),
            ),
          ),
      ),
    ],
    { concurrency: "unbounded", discard: true },
  );
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    yield* forkParked(followAgentGroups(engine, yield* environment.getEnvironmentId));
  }),
).pipe(Layer.provide(SeenMessages.layer));
