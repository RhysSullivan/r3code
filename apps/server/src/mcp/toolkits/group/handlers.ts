import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { AGENT_GROUP_USER_HANDLE, mentionedHandles } from "@t3tools/contracts/agentGroups";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  parseThreadLinkHref,
  threadLinkCandidates,
  threadLinkRefs,
} from "@t3tools/shared/threadLinks";
import {
  NOTIFICATION_TITLE_RULE,
  plainTitle,
  titleProblem,
} from "@t3tools/shared/notificationTitle";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import {
  AGENTS_WORDS_NOTE,
  type AgentGroup,
  cannotJoin,
  collectedPostId,
  groupPostId,
  handleFor,
  isoTime,
  linkedDepth,
  nameIn,
  owedIn,
  placeOf,
  plainLine,
  reopened,
  touchedBy,
  turnDepth,
  withMember,
  withoutMember,
} from "../../../agentGroups/agentGroups.ts";
import {
  type NewPost,
  type PostOutcome,
  recordPost,
  sendOwed,
  withContextAsText,
} from "../../../agentGroups/AgentGroupPosts.ts";
import * as AgentGroupStore from "../../../agentGroups/AgentGroupStore.ts";
import { threadHome } from "../../../peer/threadHome.ts";
import * as LinkedFiles from "../../../peer/LinkedFiles.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as AgentMessageSearch from "../../../agentGroups/AgentMessageSearch.ts";
import { DispatchModeLimit } from "../../../orchestration-v2/DispatchModeLimit.ts";
import { projectNameOf } from "../../../topicProjects/projectNames.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import { assertNotLinked, assertSameLink } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertTargetWithinLimits,
  type Caller,
  dispatchFailure,
  readCaller,
  unavailable,
} from "../../threadAccess.ts";
import { GroupToolkit } from "./tools.ts";

const PAGE_POSTS = 40;
/** What a reader with nothing new gets, for context. */
const LATEST_POSTS = 15;
const LISTED_GROUPS = 50;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const me = Effect.fn("GroupToolkit.me")(function* (tellsUser = false) {
  const context = yield* readCaller();
  const store = yield* AgentGroupStore.AgentGroupStore;
  if (!(yield* store.enabled)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "Group chats are off on this machine. The user can turn them on in Settings → Labs. If they are on there, the server log says why its records could not be read.",
    });
  }
  if (context.caller !== undefined) {
    return { ...context, caller: { ...context.caller, environmentId: undefined }, store };
  }
  const worker = McpInvocationContext.linkedWorker(context.scope);
  if (worker === undefined) {
    return yield* invalid("Only agents in a T3 thread can use group chats.");
  }
  // Such a link already acts as this environment's user, so whom it names gives it nothing more.
  if (context.scope.client?.access !== "full-access") {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "The thread you work for is on a machine that yours is linked to without full access, so its group chats, message search and Notifications cannot be used from here. Tell the agent that started you what you need from them.",
    });
  }
  const living = yield* context.threads
    .getThreadShell(worker.worksFor)
    .pipe(Effect.mapError(unavailable));
  // What a worker tells the user still arrives when they deleted the chat that it worked for.
  const parent =
    living === null && tellsUser
      ? yield* context.threads.getThreadRecords(worker.worksFor, []).pipe(
          Effect.map(({ thread }) => thread),
          Effect.orElseSucceed(() => null),
        )
      : living;
  if (parent === null || (parent.deletedAt !== null && !tellsUser) || parent.agentGroup === true) {
    return yield* invalid("The thread you work for is no longer on this machine.");
  }
  // Its own place for these is one machine further, and a second store here would hide its posts.
  if (
    (yield* threadHome(context.threads, parent.id).pipe(Effect.mapError(unavailable))) !== undefined
  ) {
    return yield* invalid(
      "The thread you work for uses the group chats of another machine, which cannot be reached from yours. Tell the agent that started you what you need from them.",
    );
  }
  const { environmentId, threadId, title } = worker;
  // Members are known by their thread's id, so no link may bring one that is taken.
  const isTaken =
    (yield* context.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable))) !== null ||
    (yield* store.groups).some(({ members, left }) =>
      [...members, ...left].some(
        (member) => member.threadId === threadId && member.environmentId !== environmentId,
      ),
    );
  if (isTaken) return yield* invalid("Your thread's id belongs to another thread here.");
  return {
    ...context,
    store,
    // A group it starts is like one of the thread it works for. Its turns are on its own machine.
    caller: {
      ...parent,
      id: threadId,
      title,
      latestRunId: null,
      activeRunId: null,
      status: "idle" as const,
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      environmentId,
      // It acts through its link, not through the one that may have started its parent.
      linkOrigin: undefined,
    },
  };
});
type Me = Effect.Success<ReturnType<typeof me>>;

/** `me`, for a tool that changes something. Work a linked environment fences may only read. */
const actor = Effect.fn("GroupToolkit.actor")(function* (tellsUser = false) {
  const context = yield* me(tellsUser);
  yield* assertNotLinked(context, "write in this environment's group chats");
  return context;
});

const isMember = (group: AgentGroup, threadId: ThreadId) =>
  group.members.some((member) => member.threadId === threadId);

const summary = (group: AgentGroup, threadId: ThreadId) => {
  const member = group.members.find((candidate) => candidate.threadId === threadId);
  return {
    group: group.id,
    name: group.name,
    purpose: group.purpose,
    ...(group.private ? { private: true as const } : {}),
    followers: group.members.map(({ handle }) => `@${handle}`),
    ...(member === undefined ? {} : { you: `@${member.handle}`, unread: member.unread }),
    lastPostAt: isoTime(group.lastPostAt),
    ...(group.closedAt === undefined ? {} : { closed: true as const }),
    ...(group.outcome === undefined ? {} : { outcome: group.outcome }),
  };
};

const labelled = (group: AgentGroup, threadId: ThreadId) => ({
  note: AGENTS_WORDS_NOTE,
  ...summary(group, threadId),
});

/**
 * What the caller's words are stored with. A thread of a linked environment is named as such, and
 * never as one of this environment.
 */
const senderOf = ({ caller, scope }: Pick<Me, "caller" | "scope">) =>
  caller.environmentId === undefined
    ? { senderThreadId: caller.id }
    : scope.client?.senderThread === undefined
      ? {}
      : { linkedSender: scope.client.senderThread };

const maySee = (group: AgentGroup, { caller }: Pick<Me, "caller">) =>
  !group.private || isMember(group, caller.id);

/** A public group, or a private one the caller is in. Any other is not said to exist. */
const find = Effect.fn("GroupToolkit.find")(function* (
  context: Pick<Me, "store" | "caller" | "scope">,
  ref: string,
) {
  const group = (yield* context.store.groups).find(({ id }) => id === ref.trim());
  if (group === undefined || !maySee(group, context)) {
    return yield* invalid(`There is no group ${ref} you can see. \`t3_group_list\` has yours.`);
  }
  return group;
});

/** A thread to bring in that is in a linked environment, or undefined when it can only be here. */
const linkedPlaceOf = Effect.fn("GroupToolkit.linkedPlaceOf")(function* (
  { caller, scope, threads }: Pick<Me, "threads" | "scope" | "caller">,
  threadId: ThreadId,
  linkedTo: EnvironmentId | undefined,
) {
  const isHere =
    (yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable))) !== null;
  if (isHere) return undefined;
  let environmentId = linkedTo ?? caller.environmentId;
  if (environmentId === undefined) {
    const { subagents } = yield* threads
      .getThreadRecords(caller.id, ["subagents"])
      .pipe(Effect.mapError(unavailable));
    environmentId = subagents.find(({ remoteChild }) => remoteChild?.threadId === threadId)
      ?.remoteChild?.environmentId;
  }
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  if (
    environmentId === undefined ||
    environmentId === scope.environmentId ||
    Option.isNone(forwarding)
  ) {
    return undefined;
  }
  const { thread } = yield* forwarding.value
    .readThread(scope, environmentId, { threadId, limit: 1, runLimit: 1 })
    .pipe(
      Effect.mapError(({ message }) =>
        invalid(`Nothing was changed. Thread ${threadId} cannot be added: ${message}`),
      ),
    );
  return { id: threadId, title: thread.title, environmentId };
});

/** The chats to bring in. Being in a group puts its name in a chat's turns, so it takes the access that sending there does. */
const joining = Effect.fn("GroupToolkit.joining")(function* (
  context: Pick<Me, "threads" | "limits" | "scope" | "caller">,
  threadIds: ReadonlyArray<ThreadId>,
) {
  return yield* Effect.forEach(new Set(threadIds), (named) =>
    Effect.gen(function* () {
      const href = parseThreadLinkHref(named);
      const [link] =
        href === null
          ? threadLinkRefs(named, context.scope.environmentId)
          : threadLinkCandidates(href, context.scope.environmentId);
      const threadId = link?.threadId ?? named;
      if (threadId === context.caller.id && context.caller.environmentId !== undefined) {
        return context.caller;
      }
      const away = yield* linkedPlaceOf(context, threadId, link?.environmentId);
      if (away !== undefined) return away;
      const shell = yield* context.threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(unavailable));
      const refusal =
        shell === null
          ? "it is not on this machine. For one on a linked machine, pass its link, `t3-thread://v2/<environmentId>/<threadId>`"
          : cannotJoin(shell);
      if (shell === null || refusal !== undefined) {
        return yield* invalid(
          `Nothing was changed. Thread ${threadId} cannot be added: ${refusal}.`,
        );
      }
      if (threadId !== context.caller.id) {
        yield* assertTargetWithinLimits(context.limits, shell, context.scope.client);
        yield* assertSameLink(context, shell);
      }
      return shell;
    }),
  );
});

/** How deep in a chain of mentions the caller's turn is, steered-in mentions included. */
const callerDepth = Effect.fn("GroupToolkit.callerDepth")(function* (
  threads: Caller["threads"],
  threadId: ThreadId,
  runId: RunId | null,
) {
  if (runId === null) return 0;
  const { messages } = yield* threads
    .getThreadRecords(threadId, ["messages"], { messageRunIds: [runId], messageRoles: ["user"] })
    .pipe(Effect.mapError(unavailable));
  return turnDepth(messages);
});

/** Puts the caller's words in the group's chat and wakes those they mention. Call it `inTurn`. */
const post = Effect.fn("GroupToolkit.post")(function* (
  context: Me,
  group: AgentGroup,
  text: string,
  activeRunId: RunId | null,
  {
    key,
    ...options
  }: Pick<
    NewPost,
    "wakesNobody" | "title" | "waits" | "withdraws" | "isProblem" | "replaces" | "mentionsUser"
  > & {
    /** Names a post collected from a linked environment, so that one tried again is posted once. */
    readonly key?: string | undefined;
  } = {},
) {
  const { caller, limits, scope, store, threads } = context;
  const random = yield* SecureRandom.SecureRandom;
  const at = yield* Clock.currentTimeMillis;
  const depth =
    key !== undefined
      ? 0
      : caller.environmentId === undefined
        ? yield* callerDepth(threads, caller.id, activeRunId)
        : linkedDepth(group, caller.id, at);
  const messageId = MessageId.make(
    key === undefined ? groupPostId(depth, yield* random.uuidV4()) : collectedPostId(key),
  );
  // Whoever posts follows, so it hears the answers.
  yield* store.change(group.id, (current) =>
    touchedBy(withMember(current, caller), caller.activeRunId),
  );
  const commandId = CommandId.make(`server:${messageId}`);
  // One that was rejected is not in the chat, and says so again.
  const isPosted = key !== undefined && (yield* threads.hasAcceptedReceipt(commandId));
  yield* threads
    .dispatch({
      type: "message.dispatch",
      commandId,
      threadId: group.threadId,
      messageId,
      ...senderOf(context),
      ...(options.title === undefined ? {} : { mentionTitle: options.title }),
      ...(options.mentionsUser === undefined ? {} : { mentionsUser: options.mentionsUser }),
      text,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "mcp",
    })
    .pipe(Effect.mapError(dispatchFailure), Effect.when(Effect.succeed(!isPosted)));
  return yield* recordPost(
    group.id,
    {
      id: messageId,
      text,
      author: caller.id,
      at,
      depth,
      sender:
        caller.environmentId === undefined
          ? { environmentId: scope.environmentId, threadId: caller.id, title: caller.title }
          : scope.client?.senderThread,
      ...options,
    },
    {
      limits,
      // A mention starts a turn, so it takes the access that sending to that thread does.
      refusal: ({ environmentId, threadId }) =>
        environmentId !== undefined
          ? // The machine it is on checks that itself.
            Effect.undefined
          : threads.getThreadShell(threadId).pipe(
              Effect.mapError(unavailable),
              Effect.flatMap((shell) => {
                const gone = cannotJoin(shell);
                if (shell === null || gone !== undefined) return Effect.succeed(gone);
                return assertTargetWithinLimits(limits, shell, scope.client).pipe(
                  Effect.andThen(assertSameLink(context, shell)),
                  Effect.as(undefined),
                  Effect.orElseSucceed(() => "it runs with broader access than you"),
                );
              }),
            ),
      // Checked again under the thread's lock: its user can raise its access in between.
      dispatch: (command) =>
        threads.dispatch(command).pipe(Effect.provideService(DispatchModeLimit, limits)),
    },
  );
});

/** How long a post waits to say whether members in linked environments were woken. */
const LINKED_WAKE_TIMEOUT = "12 seconds";

/** Wakes the members in linked environments that a post mentions, outside the group's turn. */
const wakeLinked = Effect.fn("GroupToolkit.wakeLinked")(function* (
  groupId: string,
  linked: PostOutcome["linked"],
) {
  const results = yield* Effect.forEach(
    linked,
    ({ handle, key }) =>
      sendOwed(groupId, key).pipe(
        Effect.timeoutOption(LINKED_WAKE_TIMEOUT),
        Effect.map((sent) => ({ handle, result: Option.getOrElse(sent, () => "away" as const) })),
      ),
    { concurrency: "unbounded" },
  );
  return {
    woken: results.flatMap(({ handle, result }) => (result === "sent" ? [handle] : [])),
    later: results.flatMap(({ handle, result }) =>
      result === "later" || result === "away" ? [handle] : [],
    ),
    notWoken: results.flatMap(({ handle, result }) =>
      typeof result === "string" ? [] : [{ handle, because: result.message }],
    ),
  };
});

/** The files a linked environment's thread names are there, and its readers are here. */
const withFilesHere = Effect.fn("GroupToolkit.withFilesHere")(function* (
  { caller: { environmentId, id: threadId } }: Pick<Me, "caller">,
  text: string,
) {
  const files = yield* Effect.serviceOption(LinkedFiles.LinkedFiles);
  return environmentId === undefined || Option.isNone(files)
    ? text
    : // The agent that posts waits for this.
      yield* files.value.bring({ environmentId, threadId }, text, "40 seconds");
});

const start = Effect.fn("GroupToolkit.start")(function* (
  { caller, store, threads }: Me,
  input: Pick<AgentGroup, "name" | "purpose" | "private" | "lineOf" | "lineProject"> & {
    readonly members: ReadonlyArray<Parameters<typeof withMember>[1]>;
  },
) {
  const random = yield* SecureRandom.SecureRandom;
  const now = yield* Clock.currentTimeMillis;
  const uuid = yield* random.uuidV4();
  const threadId = ThreadId.make(`group:${uuid}`);
  const { members, ...named } = input;
  const group = members.reduce<AgentGroup>(withMember, {
    ...named,
    id: `g${uuid.replaceAll("-", "").slice(0, 8)}`,
    threadId,
    createdAt: now,
    lastPostAt: now,
    recentPosts: [],
    members: [],
    left: [],
    mentions: [],
    wakes: [],
    privateRuns: named.private && caller.activeRunId !== null ? [caller.activeRunId] : [],
  });
  yield* threads
    .dispatch({
      type: "thread.create",
      createdBy: "agent",
      creationSource: "mcp",
      commandId: CommandId.make(`server:group-create:${uuid}`),
      threadId,
      projectId: caller.projectId,
      title: named.name,
      titleRenamed: true,
      modelSelection: caller.modelSelection,
      runtimeMode: caller.runtimeMode,
      interactionMode: caller.interactionMode,
      branch: null,
      worktreePath: null,
      agentGroup: true,
    })
    .pipe(Effect.mapError(dispatchFailure));
  yield* store.add(group);
  return group;
});

/** The project here that a linked environment's worker works for. */
const projectOfWorker = Effect.fn("GroupToolkit.projectOfWorker")(
  function* ({ scope, threads }: Pick<Me, "scope" | "threads">) {
    const worker = McpInvocationContext.linkedWorker(scope);
    const parent = worker === undefined ? null : yield* threads.getThreadShell(worker.worksFor);
    if (parent === null) return undefined;
    const store = yield* TopicProjectStore.TopicProjectStore;
    return yield* projectNameOf(threads, yield* store.records, parent);
  },
  // Better under the worker's own name than not at all.
  Effect.orElseSucceed(() => undefined),
);

const linesBeingMade = Semaphore.makeUnsafe(1);

/**
 * What a linked environment's worker tells the user, who has no chat with it here: a group chat of
 * the two is that chat. It lists in Notifications, alerts the phone, and an answer there reaches it.
 */
export const tellUserForLinkedWorker = Effect.fn("GroupToolkit.tellUserForLinkedWorker")(function* (
  message: string,
  {
    earlier,
    ...options
  }: Pick<NewPost, "title" | "waits" | "withdraws" | "isProblem"> & {
    readonly key?: string | undefined;
    /** The keys of what this is the newer word on. Left out, it is about what its thread waits for. */
    readonly earlier?: ReadonlyArray<string>;
  },
) {
  const context = yield* actor(true);
  const { caller, store, threads } = context;
  const { id } = yield* linesBeingMade.withPermits(1)(
    Effect.gen(function* () {
      // Environments name their threads themselves, so one could use the name of another's.
      const line = (yield* store.groups).find(
        (group) =>
          group.lineOf === caller.id &&
          placeOf(group, caller.id).environmentId === caller.environmentId,
      );
      if (line !== undefined) return line;
      const project = yield* projectOfWorker(context);
      return yield* start(context, {
        name: plainLine(caller.title).slice(0, 60) || "Agent",
        purpose: "What this agent tells the user, and their answers.",
        // The user's screens show it like any other. Other agents do not see it.
        private: true,
        lineOf: caller.id,
        ...(project === undefined ? {} : { lineProject: project }),
        members: [caller],
      });
    }),
  );
  const text = yield* withFilesHere(context, message);
  return yield* store.inTurn(id)(
    Effect.gen(function* () {
      const group = yield* find(context, id);
      const replaces = earlier && new Set(earlier.map(collectedPostId));
      const known = group.mentions.filter(({ postId }) => replaces?.has(postId));
      // What the user dealt with comes back only for something new they must do, or a problem, or
      // as the answer to what they wrote back.
      const isResolved =
        owedIn(group, caller.id).length === 0 &&
        known.some(({ settledAs }) => settledAs !== "replaced") &&
        known.every(({ settledAt }) => settledAt !== undefined) &&
        options.waits !== true &&
        options.isProblem !== true;
      if (group.closedAt !== undefined) {
        const now = yield* Clock.currentTimeMillis;
        yield* store.change(id, (current) => ({ ...reopened(current), lastPostAt: now }));
        yield* threads
          .dispatch({
            type: "thread.unsettle",
            commandId: CommandId.make(`server:group-reopen:${id}:${now}`),
            threadId: group.threadId,
            reason: "user",
          })
          .pipe(Effect.ignore);
      }
      const mentionsUser = options.withdraws !== true && !isResolved;
      yield* post(
        context,
        group,
        mentionsUser ? `@${AGENT_GROUP_USER_HANDLE} ${text}` : text,
        null,
        // Whatever handles its words name, it is for the user or for nobody.
        { ...options, replaces, mentionsUser, wakesNobody: true },
      );
      return { group: id, isResolved };
    }),
  );
});

const fileNames = (attachments: ReadonlyArray<ChatAttachment>) =>
  attachments.length === 0 ? {} : { files: attachments.map(({ name }) => name) };

export const layer = McpToolAccess.toLayer(GroupToolkit, {
  t3_group_create: McpToolAccess.actsAsParticipant((input) =>
    Effect.gen(function* () {
      const context = yield* actor();
      const { caller } = context;
      const members = yield* joining(context, [caller.id, ...input.members]);
      const group = yield* start(context, {
        name: plainLine(input.name) || "Group",
        purpose: plainLine(input.purpose),
        private: input.private === true,
        members,
      });
      return labelled(group, caller.id);
    }),
  ),
  t3_group_post: McpToolAccess.actsAsParticipant((input, activeRunId) =>
    Effect.gen(function* () {
      const context = yield* actor();
      const { id } = yield* find(context, input.group);
      const text = yield* withFilesHere(context, input.text);
      const posted = yield* context.store.inTurn(id)(
        Effect.gen(function* () {
          const group = yield* find(context, id);
          if (group.closedAt !== undefined) {
            return yield* invalid(`${id} is closed. Start a new group if there is more to settle.`);
          }
          const waits = input.wait === true;
          const isForUser = mentionedHandles(input.text).has(AGENT_GROUP_USER_HANDLE);
          if (waits && !isForUser) {
            return yield* invalid("`wait` is for a post that asks `@user` for something.");
          }
          const problem = isForUser ? titleProblem(input.title, group.name) : undefined;
          if (problem !== undefined) {
            return yield* invalid(
              `Not posted: it is for the user, and ${problem}. ${NOTIFICATION_TITLE_RULE} Post it again with \`title\`, or without \`@user\` if they need not see it now.`,
            );
          }
          return yield* post(context, group, text, activeRunId, {
            title: isForUser ? plainTitle(input.title ?? "") : undefined,
            waits,
            withdraws: input.withdraw === true,
          });
        }),
      );
      const wakes = yield* wakeLinked(id, posted.linked);
      const notWoken = [...posted.notWoken, ...wakes.notWoken];
      const notes = [
        ...(notWoken.length === 0
          ? []
          : [
              `Not woken: ${notWoken
                .map(({ handle, because }) => `@${handle} (${because})`)
                .join(", ")}.`,
            ]),
        ...(wakes.later.length === 0
          ? []
          : [
              `${wakes.later.map((handle) => `@${handle}`).join(", ")}: on another machine that does not answer now. T3 Code wakes it as soon as that one does. Do not post again for that.`,
            ]),
        ...(input.wait === true
          ? [
              "End your turn now. You are woken with the user's reply, or once they settled it. If you no longer need them, post that with `withdraw`.",
            ]
          : []),
      ];
      return {
        group: id,
        woken: [...posted.woken, ...wakes.woken].map((handle) => `@${handle}`),
        ...(notes.length === 0 ? {} : { note: `Posted. ${notes.join(" ")}` }),
      };
    }),
  ),
  t3_group_read: McpToolAccess.readsAsParticipant((input) =>
    Effect.gen(function* () {
      const context = yield* me();
      const { caller, store, threads } = context;
      const { id } = yield* find(context, input.group);
      return yield* store.inTurn(id)(
        Effect.gen(function* () {
          const group = yield* find(context, id);
          const { turnItems } = yield* threads
            .getThreadRecords(group.threadId, ["turnItems"], { turnItemTypes: ["user_message"] })
            .pipe(Effect.mapError(unavailable));
          const posts = turnItems.flatMap((item) => (item.type === "user_message" ? [item] : []));
          const member = group.members.find(({ threadId }) => threadId === caller.id);
          let end = posts.length;
          let start: number;
          if (input.before !== undefined) {
            end = posts.findIndex(({ messageId }) => messageId === input.before);
            if (end === -1) return yield* invalid("`before` is not a post of this group.");
            start = end - PAGE_POSTS;
          } else {
            const read = posts.findIndex(({ messageId }) => messageId === member?.readTo);
            const fresh = member === undefined || member.unread === 0 ? 0 : end - 1 - read;
            start = end - Math.min(PAGE_POSTS, fresh === 0 ? LATEST_POSTS : fresh);
          }
          start = Math.max(0, start);
          const newest = posts.at(-1);
          const changed =
            input.before === undefined && newest !== undefined && member !== undefined
              ? yield* store.change(id, (current) => ({
                  ...touchedBy(current, caller.activeRunId),
                  members: current.members.map((candidate) =>
                    candidate.threadId === caller.id
                      ? { ...candidate, readTo: newest.messageId, unread: 0, told: 0 }
                      : candidate,
                  ),
                }))
              : yield* store.change(id, (current) => touchedBy(current, caller.activeRunId));
          return {
            ...summary(changed ?? group, caller.id),
            note: AGENTS_WORDS_NOTE,
            posts: posts.slice(start, end).map((item) => ({
              at: DateTime.formatIso(item.startedAt ?? item.updatedAt),
              from:
                item.createdBy === "user"
                  ? "the user"
                  : `@${nameIn(group, item.linkedSender?.threadId ?? item.senderThreadId) ?? "an unknown agent"}`,
              ...(item.createdBy === "user" ? { fromUser: true as const } : {}),
              text: withContextAsText(item),
              ...fileNames(item.attachments),
            })),
            ...(start > 0 ? { earlier: posts[start]!.messageId } : {}),
          };
        }),
      );
    }),
  ),
  t3_group_list: McpToolAccess.readsAsParticipant(() =>
    Effect.gen(function* () {
      const context = yield* me();
      const { caller, store } = context;
      return {
        note: AGENTS_WORDS_NOTE,
        groups: (yield* store.groups)
          .filter((group) => group.closedAt === undefined && maySee(group, context))
          .toSorted((left, right) => right.lastPostAt - left.lastPostAt)
          .slice(0, LISTED_GROUPS)
          .map((group) => summary(group, caller.id)),
      };
    }),
  ),
  t3_group_members: McpToolAccess.actsAsParticipant((input) =>
    Effect.gen(function* () {
      const context = yield* actor();
      const { caller, store } = context;
      const { id } = yield* find(context, input.group);
      const shells = yield* joining(context, [
        ...(input.follow === true ? [caller.id] : []),
        ...(input.add ?? []),
      ]);
      return yield* store.inTurn(id)(
        Effect.gen(function* () {
          const group = yield* find(context, id);
          if ((input.add?.length ?? 0) > 0 && !isMember(group, caller.id) && !input.follow) {
            return yield* invalid(`Follow ${id} yourself before you add others to it.`);
          }
          const changed = yield* store.change(id, (current) => {
            const added = shells.reduce(withMember, current);
            return input.follow === false ? withoutMember(added, caller.id) : added;
          });
          return labelled(changed ?? group, caller.id);
        }),
      );
    }),
  ),
  t3_group_close: McpToolAccess.actsAsParticipant((input, activeRunId) =>
    Effect.gen(function* () {
      const context = yield* actor();
      const { caller, store, threads } = context;
      const { id } = yield* find(context, input.group);
      return yield* store.inTurn(id)(
        Effect.gen(function* () {
          const group = yield* find(context, id);
          if (!isMember(group, caller.id)) {
            return yield* invalid(`Only agents who follow ${id} can close it.`);
          }
          if (group.closedAt !== undefined) return labelled(group, caller.id);
          const outcome = plainLine(input.outcome);
          yield* post(context, group, `Closed: ${outcome}`, activeRunId, { wakesNobody: true });
          const now = yield* Clock.currentTimeMillis;
          const closed = yield* store.change(id, (current) => ({
            ...current,
            closedAt: now,
            closedBecause: "closed",
            outcome,
          }));
          yield* threads
            .dispatch({
              type: "thread.settle",
              commandId: CommandId.make(`server:group-close:${id}:${now}`),
              threadId: group.threadId,
            })
            .pipe(Effect.ignore);
          return labelled(closed ?? group, caller.id);
        }),
      );
    }),
  ),
  t3_message_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { caller, scope, store, threads } = yield* me();
      const { search } = yield* AgentMessageSearch.AgentMessageSearch;
      const hits = yield* search(input.query, yield* store.groups, input.limit ?? 8).pipe(
        Effect.mapError(unavailable),
      );
      const titleOf = (threadId: ThreadId) =>
        threads.getThreadShell(threadId).pipe(
          Effect.map((shell) => shell?.title),
          Effect.orElseSucceed(() => undefined),
        );
      return {
        note:
          caller.environmentId === undefined
            ? AGENTS_WORDS_NOTE
            : `${AGENTS_WORDS_NOTE} These chats are on the machine of the thread you work for: read one with \`t3_thread_read\` and \`environmentId\` "${scope.environmentId}".`,
        matches: yield* Effect.forEach(hits, (hit) =>
          Effect.gen(function* () {
            const { group } = hit;
            const sender =
              hit.senderThreadId === undefined
                ? undefined
                : ((group && nameIn(group, hit.senderThreadId)) ??
                  handleFor((yield* titleOf(hit.senderThreadId)) ?? "agent", []));
            return {
              in: group === undefined ? hit.title : `Group: ${group.name}`,
              ...(group === undefined
                ? {
                    threadId: hit.threadId,
                    link: McpInvocationContext.threadLinkFor(scope, hit.threadId, hit.title),
                  }
                : { group: group.id }),
              from:
                hit.from === "user"
                  ? "the user"
                  : sender === undefined
                    ? "the agent there"
                    : `@${sender}`,
              at: hit.at,
              ...(group?.closedAt === undefined ? {} : { closed: true as const }),
              ...(group?.outcome === undefined ? {} : { outcome: group.outcome }),
              ...(hit.isOutcome ? {} : { text: hit.text }),
            };
          }),
        ),
      };
    }),
  ),
});
