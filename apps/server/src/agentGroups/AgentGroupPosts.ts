import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type {
  OrchestrationV2Command,
  OrchestrationV2LinkedSender,
} from "@t3tools/contracts/orchestrationV2";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { isFinalRefusal, type LinkedMessage } from "../peer/linkedMessage.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as PeerMessages from "../peer/PeerMessages.ts";
import {
  type AgentGroup,
  type GroupMember,
  isRecorded,
  MAX_MENTION_DEPTH,
  mentionedMembers,
  nameIn,
  type Post,
  wakeMessageId,
  wakesLeft,
  withPost,
} from "./agentGroups.ts";
import * as AgentGroupStore from "./AgentGroupStore.ts";

export interface NewPost extends Post {
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext | undefined;
  /** Members it mentions other than by handle: chats the user picked from the @ menu. */
  readonly mentions?: ReadonlySet<ThreadId>;
  /** How deep in a chain of mentions the author's turn is. */
  readonly depth: number;
  /** The author, as a linked environment knows it. */
  readonly sender?: OrchestrationV2LinkedSender | undefined;
}

export interface PostOutcome {
  readonly woken: ReadonlyArray<string>;
  /** Members in linked environments, whose wake `sendOwed` sends once the post is out. */
  readonly linked: ReadonlyArray<{ readonly handle: string; readonly key: string }>;
  /** Mentioned but not woken, with why. They still see the post on their next turn. */
  readonly notWoken: ReadonlyArray<{ readonly handle: string; readonly because: string }>;
}

const NOBODY: PostOutcome = { woken: [], linked: [], notWoken: [] };

/** The chips a user's words hold read as names and links where they cannot be shown. */
export const withContextAsText = ({
  text,
  context,
}: {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}) =>
  context === undefined
    ? text
    : projectComposerContextForProvider({ text, records: context.records });

/** How a wake by the user begins, whose words no agent can write before. */
const USER_WROTE = "[T3 Code: the user wrote this in the group chat";
const ANSWER_HOME = "answer with `send_to_user` and `mention`";

/**
 * Whether a thread that works for one in a linked environment was woken with what its user wrote
 * back. Wakes from before T3 Code passed on such answers itself asked for them in other words.
 */
export const isReplyFromHome = (text: string) =>
  text.startsWith(USER_WROTE) && text.includes(ANSWER_HOME);

/** What a woken agent reads. A sender note from T3 Code goes above it when an agent wrote the post. */
export const wakeText = (
  group: Pick<AgentGroup, "id" | "name" | "lineOf">,
  member: GroupMember,
  from: string,
  post: NewPost,
) =>
  [
    post.author === undefined
      ? `${USER_WROTE} ${JSON.stringify(group.name)} (${group.id}) and mentioned you. These are the user's own words.]`
      : `@${from} mentioned you in the group chat that agents named ${JSON.stringify(group.name)} (${group.id}):`,
    post.text,
    member.unread > 0
      ? `[T3 Code: ${member.unread} earlier posts there are new to you; \`t3_group_read\` shows them.]`
      : "",
    // Without this, agents answered in their own chat, where the group never sees it.
    group.lineOf === member.threadId
      ? // Its machine may have no link to this one, so it cannot count on the group's tools.
        `[T3 Code: the user does not see what you write in this chat. If this needs an answer, ${ANSWER_HOME}.]`
      : "[T3 Code: the group does not see what you write in this chat. If this needs an answer, give it there with `t3_group_post`; if not, a post is not needed.]",
    post.author === undefined && group.lineOf !== member.threadId
      ? "[T3 Code: your answer there reaches their Notifications by itself, also without `@user`.]"
      : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");

/**
 * Counts a post that is in the group's chat and wakes the members it names. Everyone else hears of
 * it when their next turn starts. A post without an author is the user's: nothing an agent can call
 * leaves the author out. Call it `inTurn`; a post already counted does nothing.
 */
export const recordPost = Effect.fn("AgentGroupPosts.recordPost")(function* <E1, R1, E2, R2>(
  id: string,
  post: NewPost,
  {
    refusal,
    dispatch,
    limits = { runtimeMode: "full-access", interactionMode: "default" },
  }: {
    /** The author's modes, which no member in a linked environment may be above. The user has none. */
    readonly limits?: LinkedMessage["limits"];
    /** Why this member may not be woken by this author, or undefined when it may. */
    readonly refusal: (member: GroupMember) => Effect.Effect<string | undefined, E1, R1>;
    readonly dispatch: (command: OrchestrationV2Command) => Effect.Effect<unknown, E2, R2>;
  },
) {
  const store = yield* AgentGroupStore.AgentGroupStore;
  const group = (yield* store.groups).find((candidate) => candidate.id === id);
  if (group === undefined || isRecorded(group, post.id)) return NOBODY;
  const now = yield* Clock.currentTimeMillis;
  const from =
    post.author === undefined ? "the user" : (nameIn(group, post.author) ?? "an unknown agent");

  const notWoken: Array<PostOutcome["notWoken"][number]> = [];
  const wake: Array<GroupMember> = [];
  let left = post.author === undefined ? Number.POSITIVE_INFINITY : wakesLeft(group, now);
  for (const member of mentionedMembers(group.members, post)) {
    const because =
      post.depth >= MAX_MENTION_DEPTH
        ? "agents have been answering each other's mentions for a while"
        : left <= 0
          ? "this group reached its limit of wake-ups for the hour"
          : yield* refusal(member);
    if (because !== undefined) {
      notWoken.push({ handle: member.handle, because });
      continue;
    }
    // Written down as a wake only once it was sent, but counted against the limit either way.
    left--;
    wake.push(member);
  }

  const woken = new Set<ThreadId>();
  const owed: Array<LinkedMessage> = [];
  for (const member of wake) {
    if (member.environmentId !== undefined) {
      const message: LinkedMessage = {
        key: `group-mention:${post.id}:${member.threadId}`,
        environmentId: member.environmentId,
        threadId: member.threadId,
        text: wakeText(group, member, from, { ...post, text: withContextAsText(post) }),
        limits,
        ...(post.sender === undefined ? {} : { sender: post.sender }),
        ...(post.attachments === undefined || post.attachments.length === 0
          ? {}
          : { attached: { threadId: group.threadId, attachments: post.attachments } }),
      };
      // Written down with the post, and sent only after: a machine that is slow or away must hold up
      // neither the group nor the post, and a restart in between must not lose it.
      owed.push(message);
      woken.add(member.threadId);
      continue;
    }
    const sent = yield* dispatch({
      type: "message.dispatch",
      // The same post never wakes the same member twice, whoever repeats it.
      commandId: CommandId.make(`server:group-mention:${post.id}:${member.threadId}`),
      threadId: member.threadId,
      messageId: MessageId.make(
        wakeMessageId(
          post.author === undefined ? 0 : post.depth + 1,
          group,
          post.id,
          member.handle,
        ),
      ),
      text: wakeText(group, member, from, post),
      attachments: post.attachments ?? [],
      ...(post.context === undefined ? {} : { context: post.context }),
      dispatchMode: { type: "queue_after_active" },
      // It joins a running turn that takes it as it is, and waits for its own turn otherwise.
      deliveryIntent: "auto",
      createdBy: "agent",
      // From the user, T3 Code passes it on: as `user` it would count as a message to answer in
      // that chat, and search would find a private group's words there.
      ...(post.author === undefined
        ? { creationSource: "server" as const }
        : { creationSource: "mcp" as const, senderThreadId: post.author }),
    }).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning("Could not wake a group member", {
          cause,
          threadId: member.threadId,
        }).pipe(Effect.as(false)),
      ),
    );
    if (sent) woken.add(member.threadId);
    else notWoken.push({ handle: member.handle, because: "its chat did not take the message" });
  }
  const depth = post.author === undefined ? 0 : post.depth + 1;
  yield* store.change(id, (current) => withPost(current, post, { from, now, woken, depth, owed }));
  return {
    woken: wake.flatMap(({ environmentId, handle, threadId }) =>
      woken.has(threadId) && environmentId === undefined ? [handle] : [],
    ),
    linked: owed.map(({ key, threadId }) => ({ key, handle: nameIn(group, threadId) ?? "agent" })),
    notWoken,
  } satisfies PostOutcome;
});

/**
 * Sends one wake that a group owes a member in a linked environment, and forgets it once it is
 * there or can never be. `later` leaves it owed, as does `away`, for a machine that does not answer. The linked side knows it by its key, so another
 * try after a lost answer or a restart wakes nobody twice.
 */
export const sendOwed = Effect.fn("AgentGroupPosts.sendOwed")(function* (
  groupId: string,
  key: string,
) {
  const store = yield* AgentGroupStore.AgentGroupStore;
  const peers = yield* PeerMessages.PeerMessages;
  return yield* store.sending.withLock(
    key,
    Effect.gen(function* () {
      const message = (yield* store.groups)
        .find(({ id }) => id === groupId)
        ?.owed?.find((candidate) => candidate.key === key);
      if (message === undefined) return "sent" as const;
      const result = yield* peers.send(message).pipe(
        Effect.as("sent" as const),
        Effect.catch((failure) =>
          Effect.succeed(
            PeerMcpClient.isPeerTransportFailure(failure)
              ? ("away" as const)
              : isFinalRefusal(failure)
                ? failure
                : ("later" as const),
          ),
        ),
      );
      if (result === "later" || result === "away") return result;
      yield* store.change(groupId, ({ owed: all = [], ...group }) => {
        const rest = all.filter((candidate) => candidate.key !== key);
        return rest.length === 0 ? group : { ...group, owed: rest };
      });
      if (result !== "sent") {
        yield* Effect.logWarning("A linked group member could not be woken", {
          groupId,
          threadId: message.threadId,
          reason: result.message,
        });
      }
      return result;
    }),
  );
});
