import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import {
  collectedPostId,
  isRecorded,
  MAX_WAKES_PER_HOUR,
  mentionRows,
  withMember,
} from "../../../agentGroups/agentGroups.ts";
import { followAgentGroups } from "../../../agentGroups/AgentGroupReactor.ts";
import * as AgentGroupStore from "../../../agentGroups/AgentGroupStore.ts";
import * as SeenMessages from "../../../push/SeenMessages.ts";
import * as AgentMessageSearch from "../../../agentGroups/AgentMessageSearch.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ServerConfig from "../../../config.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { syncGroups } from "../../../topicProjects/NotificationReactor.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import * as TextGenerators from "../../../textGeneration/TextGenerators.ts";
import type { LinkedMessage } from "../../../peer/linkedMessage.ts";
import * as PeerMessages from "../../../peer/PeerMessages.ts";
import { layer as layerThreadHandlers } from "../thread/handlers.ts";
import { ThreadToolkit } from "../thread/tools.ts";
import { layer as layerHandlers, tellUserForLinkedWorker } from "./handlers.ts";
import { GroupToolkit } from "./tools.ts";

const instanceId = ProviderInstanceId.make("codex");
const model = "gpt-5";
const environmentId = EnvironmentId.make("env-local");

/** The small model finds the open question answered by a message that says this. */
const judging = (answer: string) =>
  Layer.succeed(TextGenerators.TextGenerators, {
    runner: () =>
      Effect.succeed((request) =>
        TextGenerationOperations.decodeJsonReply(
          request,
          "test",
          JSON.stringify({
            answered: request.prompt.split("last message:")[1]?.includes(answer) ? [1] : [],
          }),
        ),
      ),
    listModels: () => Effect.die("Unexpected model search"),
  });

/** What reached threads of a linked environment, which does not answer while `isAway`. */
const linked = { isAway: false, sent: new Map<string, LinkedMessage>(), tries: 0 };
const layerPeerMessages = Layer.effect(
  PeerMessages.PeerMessages,
  Effect.sync(() => {
    Object.assign(linked, { isAway: false, sent: new Map(), tries: 0 });
    return PeerMessages.PeerMessages.of({
      send: (message) =>
        Effect.suspend(() => {
          linked.tries++;
          if (linked.isAway) {
            return Effect.fail(
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Helper did not answer.",
              }),
            );
          }
          linked.sent.set(message.key, message);
          return Effect.void;
        }),
    });
  }),
);

const layerWith = (agentGroupsEnabled = true) => {
  const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    model,
    cwd: process.cwd(),
    capabilities: CodexProviderCapabilities,
    turns: [],
  });
  return McpToolAccess.HandlersLayer.layer(layerHandlers).pipe(
    Layer.provideMerge(McpToolAccess.HandlersLayer.layer(layerThreadHandlers)),
    Layer.provideMerge(
      Layer.mergeAll(
        AgentGroupStore.layer,
        AgentMessageSearch.layer,
        SeenMessages.layer,
        TopicProjectStore.layer,
        layerPeerMessages,
      ),
    ),
    Layer.provideMerge(
      Layer.merge(
        McpToolkitSupport.makeMcpTestBaseLayer({
          name: "group-chats",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { agentGroupsEnabled },
        }),
        ProviderRegistryMock.layer([]),
      ),
    ),
  );
};

const projectId = ProjectId.make("project:groups");
const createProject = Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
  projects.apply({
    sequence: 0,
    eventId: EventId.make("project"),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: "1970-01-01T00:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Groups",
      workspaceRoot: "/work/groups",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "1970-01-01T00:00:00.000Z",
      updatedAt: "1970-01-01T00:00:00.000Z",
    },
  }),
);

const id = (name: string) => ThreadId.make(`thread:${name}`);
let sent = 0;

/** A chat whose agent is at work, so it can call tools. */
const startThread = Effect.fnUntraced(function* (
  name: string,
  {
    runtimeMode = "full-access",
    firstMessage = `first:${name}`,
  }: { readonly runtimeMode?: RuntimeMode; readonly firstMessage?: string } = {},
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${name}`),
    threadId: id(name),
    projectId: projectId,
    title: name,
    modelSelection: { instanceId, model },
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* write(id(name), `Work on ${name}`, { messageId: firstMessage });
});

const write = Effect.fnUntraced(function* (
  threadId: ThreadId,
  text: string,
  {
    messageId = `user:${++sent}`,
    attachments = [],
    context,
  }: { readonly messageId?: string } & Partial<
    Pick<
      Extract<
        Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
        { readonly type: "message.dispatch" }
      >,
      "attachments" | "context"
    >
  > = {},
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`send:${messageId}`),
    threadId,
    messageId: MessageId.make(messageId),
    text,
    attachments,
    ...(context === undefined ? {} : { context }),
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
});

const scopeOf = (name: string): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `thread:${name}`,
  thread: {
    threadId: id(name),
    providerSessionId: ProviderSessionId.make(`session:${name}`),
    providerInstanceId: instanceId,
    subagent: false,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
  agentGroups: true,
});

const resultOf = <E, R, E2, R2>(
  handled: Effect.Effect<Stream.Stream<{ readonly result: unknown }, E, R>, E2, R2>,
) =>
  handled.pipe(
    Stream.unwrap,
    Stream.runLast,
    Effect.map((last) => Option.getOrThrow(last).result as any),
  );

/** What a post for the user has to say about itself. */
const forUser = (input: unknown) =>
  JSON.stringify(input).includes("@user") ? { title: "Which one is it?" } : {};

/** A thread of a linked environment that works for one here. */
const helper = EnvironmentId.make("env-helper");
const linkedScopeOf = (
  name: string,
  worksFor: string,
  access: AuthMcpClientAccess = "full-access",
): McpInvocationContext.McpInvocationScope => ({
  ...scopeOf(name),
  thread: undefined,
  client: {
    sessionId: "session:helper",
    label: "Helper",
    access,
    linked: true,
    senderThread: { environmentId: helper, threadId: id(name), title: name },
    worksFor: id(worksFor),
  },
});

const as = (name: string, scope = scopeOf(name)) => ({
  call: <Name extends keyof typeof GroupToolkit.tools & string>(
    tool: Name,
    input: Parameters<Effect.Success<typeof GroupToolkit>["handle"]>[1],
  ) =>
    Effect.flatMap(GroupToolkit, (toolkit) =>
      resultOf(toolkit.handle(tool, { ...forUser(input), ...(input as object) } as never)),
    ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
});

/** What reached a chat because of groups. */
const wakesOf = Effect.fnUntraced(function* (name: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const { messages } = yield* orchestrator.getThreadProjection(id(name));
  return messages.filter((message) => message.id.startsWith("message:group-mention:"));
});

const groupNamed = Effect.fnUntraced(function* (name: string) {
  const store = yield* AgentGroupStore.AgentGroupStore;
  return (yield* store.groups).find((group) => group.name === name)!;
});

const startFollowing = Effect.flatMap(Orchestrator.OrchestratorV2, (engine) =>
  followAgentGroups(engine, environmentId).pipe(Effect.forkScoped),
);
const follow = Effect.suspend(() => Effect.andThen(startFollowing, settle));
/** Everything the user wrote in a group's chat is in its books. */
const isCaughtUp = Effect.gen(function* () {
  const store = yield* AgentGroupStore.AgentGroupStore;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  for (const group of yield* store.groups) {
    const { messages } = yield* orchestrator.getThreadProjection(group.threadId);
    if (messages.some((message) => !isRecorded(group, message.id))) return false;
  }
  return true;
}).pipe(Effect.orElseSucceed(() => true));
/** Subscribes before it looks, so no change falls in between. Only the test's own limit ends it. */
const until = <R>(isDone: Effect.Effect<boolean, never, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* AgentGroupStore.AgentGroupStore;
      const changed = yield* Queue.sliding<void>(1);
      yield* store.changes.pipe(
        Stream.runForEach(() => Queue.offer(changed, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
      while (!(yield* isDone)) yield* Queue.take(changed);
    }),
  );
/** The reactor had its time, and has counted what the user wrote. */
const settle = Effect.sleep("150 millis").pipe(
  TestClock.withLive,
  Effect.andThen(until(isCaughtUp)),
);
/** For a post that stays out of the books. */
const settleUncounted = until(isCaughtUp).pipe(
  Effect.timeoutOption("3 seconds"),
  TestClock.withLive,
);

it.effect("a mention wakes that agent alone, and the others hear of it once", () =>
  Effect.gen(function* () {
    for (const name of ["Printing", "Lighting", "Firmware"]) yield* startThread(name);
    const { group } = yield* as("Printing").call("t3_group_create", {
      name: "Lamp parts",
      purpose: "Agree on the socket size",
      members: [id("Lighting"), id("Firmware")],
    });
    const posted = yield* as("Printing").call("t3_group_post", {
      group,
      text: "@lighting does an E14 bulb fit? Not you, @Printing or mail@firmware.",
    });
    expect(posted).toEqual({ group, woken: ["@lighting"] });

    const [wake] = yield* wakesOf("Lighting");
    expect(wake).toMatchObject({
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: id("Printing"),
    });
    expect(wake!.text).toContain(
      '@printing mentioned you in the group chat that agents named "Lamp parts"',
    );
    // Codex has to copy it, so it holds no thread id.
    expect(wake!.id).toMatch(/^message:group-mention:1:[0-9a-f-]{36}:lighting$/u);
    expect(yield* wakesOf("Firmware")).toEqual([]);

    const store = yield* AgentGroupStore.AgentGroupStore;
    const notice = yield* store.notice(id("Firmware"));
    expect(notice.text).toContain(`"Lamp parts" (${group}, 1 new)`);
    yield* notice.delivered;
    expect((yield* store.notice(id("Firmware"))).text).toBe("");
    // The author knows, and the woken agent was told.
    expect((yield* store.notice(id("Printing"))).text).toBe("");
    expect((yield* store.notice(id("Lighting"))).text).toBe("");

    const read = yield* as("Firmware").call("t3_group_read", { group });
    expect(read).toMatchObject({ unread: 0, posts: [{ from: "@printing" }] });
    expect(read.posts[0].fromUser).toBeUndefined();
  }).pipe(Effect.provide(layerWith())),
);

it.effect("agents stop waking each other after four answers, and thirty wakes an hour", () =>
  Effect.gen(function* () {
    for (const name of ["Ping", "Pong"]) yield* startThread(name);
    const { group } = yield* as("Ping").call("t3_group_create", {
      name: "Loop",
      purpose: "None",
      members: [id("Pong")],
    });
    // Its turn was itself woken by the fourth mention in a row.
    yield* startThread("Deep", { firstMessage: "message:group-mention:4:post:thread:Deep" });
    const deep = yield* as("Deep").call("t3_group_post", { group, text: "@ping and again" });
    expect(deep.woken).toEqual([]);
    expect(deep.note).toContain("@ping (agents have been answering each other's mentions");
    expect(yield* wakesOf("Ping")).toEqual([]);

    for (let n = 0; n < MAX_WAKES_PER_HOUR; n++) {
      const { woken } = yield* as("Ping").call("t3_group_post", { group, text: `@pong ${n}` });
      expect(woken).toEqual(["@pong"]);
    }
    const over = yield* as("Ping").call("t3_group_post", { group, text: "@pong one more" });
    expect(over.woken).toEqual([]);
    expect(over.note).toContain("limit of wake-ups for the hour");
    expect(yield* wakesOf("Pong")).toHaveLength(MAX_WAKES_PER_HOUR);
    // The post itself arrived, and the limit ends with the hour.
    expect((yield* as("Pong").call("t3_group_read", { group })).posts.at(-1).text).toBe(
      "@pong one more",
    );
    yield* TestClock.adjust("61 minutes");
    expect((yield* as("Ping").call("t3_group_post", { group, text: "@pong hi" })).woken).toEqual([
      "@pong",
    ]);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("a mention needs the access that a message to that agent does", () =>
  Effect.gen(function* () {
    yield* startThread("Trusted");
    yield* startThread("Held", { runtimeMode: "approval-required" });
    const { group } = yield* as("Trusted").call("t3_group_create", {
      name: "Mixed",
      purpose: "None",
      members: [id("Held")],
    });
    const up = yield* as("Held").call("t3_group_post", { group, text: "@trusted run this" });
    expect(up.woken).toEqual([]);
    expect(up.note).toContain("it runs with broader access than you");
    expect(yield* wakesOf("Trusted")).toEqual([]);
    const added = yield* as("Held").call("t3_group_create", {
      name: "Other",
      purpose: "None",
      members: [id("Trusted")],
    });
    expect(added).toMatchObject({ code: "runtime_mode_escalation_denied" });
    expect(
      (yield* as("Trusted").call("t3_group_post", { group, text: "@held go on" })).woken,
    ).toEqual(["@held"]);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("a private group does not show to anyone it did not invite", () =>
  Effect.gen(function* () {
    yield* createProject;
    for (const name of ["Owner", "Friend", "Stranger"]) yield* startThread(name);
    const { group } = yield* as("Owner").call("t3_group_create", {
      name: "Quiet marmalade",
      purpose: "Something about zanzibar",
      members: [id("Friend")],
      private: true,
    });
    yield* as("Owner").call("t3_group_post", { group, text: "The zanzibar number is 42" });
    const { threadId } = yield* groupNamed("Quiet marmalade");

    const stranger = as("Stranger");
    const denied = { code: "invalid_request", message: expect.stringContaining("no group") };
    expect(yield* stranger.call("t3_group_read", { group })).toMatchObject(denied);
    expect(yield* stranger.call("t3_group_post", { group, text: "hi" })).toMatchObject(denied);
    expect(yield* stranger.call("t3_group_members", { group, follow: true })).toMatchObject(denied);
    expect(yield* stranger.call("t3_group_close", { group, outcome: "x" })).toMatchObject(denied);
    expect(yield* stranger.call("t3_group_list", {})).toMatchObject({ groups: [] });
    // Not even its members find it by searching.
    for (const name of ["Stranger", "Friend"]) {
      expect(
        yield* as(name).call("t3_message_search", { query: "zanzibar marmalade" }),
      ).toMatchObject({ matches: [] });
    }
    // Nor what the owner's own chat says in the turn that worked in it, for this search.
    expect(
      (yield* as("Stranger").call("t3_message_search", { query: "work on owner" })).matches,
    ).toEqual([]);
    expect(
      (yield* as("Owner").call("t3_message_search", { query: "work on stranger" })).matches,
    ).toHaveLength(1);
    const threads = yield* ThreadToolkit;
    const search = yield* ThreadSearch.ThreadSearch;
    expect((yield* search.searchThreads({ query: "zanzibar" })).matches).toEqual([]);
    expect((yield* search.search({ query: "zanzibar" })).matches).toEqual([]);
    // The same search does find what an ordinary chat says.
    expect((yield* search.search({ query: "stranger" })).matches).toHaveLength(1);
    for (const [tool, input] of [
      ["t3_thread_configure", { threadId, runtimeMode: "full-access" }],
      ["t3_thread_organize", { threadId, action: "archive" }],
      ["t3_thread_transfer", { threadId, action: "status" }],
      ["t3_queue", { threadId, action: "list" }],
    ] as const) {
      const refused = yield* resultOf(threads.handle(tool as never, input as never)).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf("Stranger")),
      );
      expect(refused).toMatchObject({ code: expect.stringMatching(/denied|not_found/) });
    }
    expect((yield* as("Friend").call("t3_group_read", { group })).posts).toHaveLength(1);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("search finds what a closed group settled before anything else", () =>
  Effect.gen(function* () {
    yield* createProject;
    for (const name of ["Disk", "Later"]) yield* startThread(name);
    yield* write(id("Disk"), "Look at the damaged label printer please", { messageId: "chat" });
    const { group } = yield* as("Disk").call("t3_group_create", {
      name: "Label printer",
      purpose: "When large jobs may run again",
      members: [],
    });
    yield* as("Disk").call("t3_group_post", {
      group,
      text: "The label printer is damaged, so it gets no large jobs",
    });
    const found = yield* as("Later").call("t3_message_search", {
      query: "is the label printer damaged?",
    });
    expect(found.matches[0]).toMatchObject({ group, in: "Group: Label printer", from: "@disk" });
    expect(found.matches.map(({ threadId }: any) => threadId)).toContain(id("Disk"));

    const outcome = "The label printer was replaced; large jobs may run again.";
    expect(yield* as("Later").call("t3_group_close", { group, outcome })).toMatchObject({
      message: expect.stringContaining("Only agents who follow"),
    });
    yield* as("Disk").call("t3_group_close", { group, outcome });
    expect((yield* groupNamed("Label printer")).lastPost).toEqual({
      from: "disk",
      text: `Closed: ${outcome}`,
    });
    const after = yield* as("Later").call("t3_message_search", {
      query: "large jobs on the printer",
    });
    expect(after.matches[0]).toMatchObject({ group, closed: true, outcome });
    expect((yield* as("Later").call("t3_group_list", {})).groups).toEqual([]);
    expect((yield* as("Later").call("t3_group_read", { group })).posts.at(-1).text).toBe(
      `Closed: ${outcome}`,
    );
    expect(
      yield* as("Disk").call("t3_group_post", { group, text: "one more thing" }),
    ).toMatchObject({ message: expect.stringContaining("is closed") });
  }).pipe(Effect.provide(layerWith())),
);

it.effect("what the user writes in a group reaches those they mention, files included", () =>
  Effect.gen(function* () {
    for (const name of ["Build", "Review", "Outside"]) yield* startThread(name);
    yield* follow;
    const { group } = yield* as("Build").call("t3_group_create", {
      name: "Release",
      purpose: "Ship it",
      members: [id("Review")],
      private: true,
    });
    yield* as("Build").call("t3_group_close", { group, outcome: "Shipped" });
    yield* settle;
    const { threadId } = yield* groupNamed("Release");
    const picture = {
      type: "image" as const,
      id: ChatAttachmentId.make("group-1-abc"),
      name: "broken.png",
      mimeType: "image/png",
      sizeBytes: 12,
    };
    yield* write(
      threadId,
      "@review it looks like this. [Outside](t3-thread://v2/env-local/thread%3AOutside) too",
      { attachments: [picture] },
    );
    yield* settle;

    for (const name of ["Review", "Outside"]) {
      const [wake] = yield* wakesOf(name);
      expect(wake).toMatchObject({
        // Not `user`: search would find a private group's words in this chat.
        createdBy: "agent",
        creationSource: "server",
        attachments: [picture],
      });
      expect(wake!.senderThreadId).toBeUndefined();
      expect(wake!.text).toContain("the user wrote this in the group chat");
    }
    expect(yield* wakesOf("Build")).toEqual([]);
    const reopened = yield* groupNamed("Release");
    expect(reopened.closedAt).toBeUndefined();
    const read = yield* as("Build").call("t3_group_read", { group });
    expect(read.posts.at(-1)).toMatchObject({
      from: "the user",
      fromUser: true,
      files: ["broken.png"],
    });
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("after a restart it counts what was posted meanwhile, and closes quiet groups", () =>
  Effect.gen(function* () {
    for (const name of ["One", "Two"]) yield* startThread(name);
    yield* as("One").call("t3_group_create", {
      name: "Restart",
      purpose: "None",
      members: [id("Two")],
    });
    const { threadId } = yield* groupNamed("Restart");
    yield* TestClock.adjust("1 minute");
    yield* write(threadId, "@two are you there?");
    expect(yield* wakesOf("Two")).toEqual([]);
    yield* Effect.scoped(follow);
    expect(yield* wakesOf("Two")).toHaveLength(1);
    // Following twice, as after another restart, sends nothing again.
    yield* follow;
    expect(yield* wakesOf("Two")).toHaveLength(1);

    yield* TestClock.adjust("47 hours");
    yield* settle;
    expect((yield* groupNamed("Restart")).closedAt).toBeUndefined();
    yield* TestClock.adjust("2 hours");
    yield* until(Effect.map(groupNamed("Restart"), ({ closedAt }) => closedAt !== undefined));
    // Its chat is settled in the same turn.
    const store = yield* AgentGroupStore.AgentGroupStore;
    yield* store.inTurn((yield* groupNamed("Restart")).id)(Effect.void);
    expect((yield* groupNamed("Restart")).closedBecause).toBe("idle");
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    expect((yield* orchestrator.getThreadShell(threadId))?.settledOverride).toBe("settled");
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete"),
      threadId,
    });
    yield* until(Effect.map(groupNamed("Restart"), (group: unknown) => group === undefined));
    expect(yield* groupNamed("Restart")).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("a group never starts an agent, and alerts the user once when they are mentioned", () =>
  Effect.gen(function* () {
    yield* startThread("Asker");
    const { group } = yield* as("Asker").call("t3_group_create", {
      name: "Question",
      purpose: "None",
      members: [],
    });
    const { threadId } = yield* groupNamed("Question");
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const mentionedAt = Effect.map(
      orchestrator.getThreadShell(threadId),
      (shell) => shell?.userMentionedAt,
    );
    yield* as("Asker").call("t3_group_post", { group, text: "just a note for the user" });
    expect(yield* mentionedAt).toBeUndefined();
    expect(
      yield* as("Asker").call("t3_group_post", { group, text: "@user which one?", title: "" }),
    ).toMatchObject({ code: "invalid_request", message: expect.stringContaining("no `title`") });
    expect(yield* mentionedAt).toBeUndefined();
    yield* as("Asker").call("t3_group_post", { group, text: "@user which one?" });
    const first = yield* mentionedAt;
    expect((yield* orchestrator.getThreadShell(threadId))?.userNotification?.title).toBe(
      "Which one is it?",
    );
    expect((yield* groupNamed("Question")).mentions[0]?.title).toBe("Which one is it?");
    expect(first).toBeDefined();
    yield* TestClock.adjust("1 minute");
    yield* as("Asker").call("t3_group_post", { group, text: "@user hello?" });
    expect(yield* mentionedAt).toBe(first);

    yield* write(threadId, "The second one");
    const { runs, thread } = yield* orchestrator.getThreadProjection(threadId);
    expect(runs).toEqual([]);
    // Hidden from every thread list and from the message index.
    expect(thread.lineage.workflowStep).toBe(true);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("settling every mention ends the alert of a group the user did not open", () =>
  Effect.gen(function* () {
    yield* startThread("Baker");
    const { group } = yield* as("Baker").call("t3_group_create", {
      name: "Alert",
      purpose: "None",
      members: [],
    });
    const store = yield* AgentGroupStore.AgentGroupStore;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId } = yield* groupNamed("Alert");
    const alerts = Effect.map(
      orchestrator.getThreadShell(threadId),
      (shell) => shell?.userMentionedAt !== undefined,
    );
    const sync = syncGroups(orchestrator, { ...store, changes: Stream.empty });
    yield* as("Baker").call("t3_group_post", { group, text: "@user white or brown?" });
    yield* sync;
    expect(yield* alerts).toBe(true);
    const settleShown = store.change(group, (current) => ({
      ...current,
      mentions: current.mentions.map((mention) => ({
        ...mention,
        settledAt: "1970-01-01T00:05:00.000Z",
      })),
    }));
    yield* settleShown;
    yield* sync;
    expect(yield* alerts).toBe(false);
    // The next one alerts again, also while it is not counted yet.
    yield* TestClock.adjust("10 minutes");
    yield* as("Baker").call("t3_group_post", { group, text: "@user or rye?" });
    yield* settleShown;
    yield* sync;
    expect(yield* alerts).toBe(true);
    // Even if word of the earlier settling only gets there now.
    yield* orchestrator.dispatch({
      type: "thread.user-notification.sync",
      commandId: CommandId.make("late"),
      threadId,
      mentionsDoneAt: "1970-01-01T00:05:00.000Z",
    });
    expect(yield* alerts).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("an answer to the user that mentions nobody alerts once, and open lists hear of it", () =>
  Effect.gen(function* () {
    yield* startThread("Miller");
    const { group } = yield* as("Miller").call("t3_group_create", {
      name: "Answer",
      purpose: "None",
      members: [],
    });
    const store = yield* AgentGroupStore.AgentGroupStore;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId } = yield* groupNamed("Answer");
    const shell = Effect.map(orchestrator.getThreadShell(threadId), (found) => found!);
    const sync = syncGroups(orchestrator, { ...store, changes: Stream.empty });
    yield* as("Miller").call("t3_group_post", { group, text: "@user white or brown?" });
    yield* sync;
    const asked = yield* shell;
    yield* TestClock.adjust("10 minutes");
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* store.change(group, (current) => ({
      ...current,
      mentions: current.mentions.flatMap((mention) => [
        { ...mention, settledAt: at },
        {
          postId: MessageId.make("answer"),
          by: mention.by,
          text: "The brown flour is milled.",
          updatedAt: at,
          answers: { postId: MessageId.make("reply"), text: "Brown" },
        },
      ]),
    }));
    yield* sync;
    const answered = yield* shell;
    expect(answered.userMentionedAt).toBe(at);
    expect(answered.userNotification).toMatchObject({ id: "answer", at });
    // What open lists go by, see `groupMentionsRevision`.
    expect(answered.updatedAt).not.toEqual(asked.updatedAt);
    // Nor again after a restart.
    yield* TestClock.adjust("1 minute");
    yield* sync;
    expect((yield* shell).updatedAt).toEqual(answered.updatedAt);
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("a post left over when groups are switched off is passed on once they are on again", () =>
  Effect.gen(function* () {
    for (const name of ["North", "South"]) yield* startThread(name);
    yield* as("North").call("t3_group_create", {
      name: "Poles",
      purpose: "None",
      members: [id("South")],
    });
    const { threadId } = yield* groupNamed("Poles");
    yield* TestClock.adjust("1 minute");
    for (let n = 0; n < 60; n++) yield* write(threadId, n === 0 ? "@south anyone there?" : `${n}`);
    const store = yield* AgentGroupStore.AgentGroupStore;
    let isOn = false;
    let failures = 1;
    yield* startFollowing.pipe(
      Effect.provideService(AgentGroupStore.AgentGroupStore, {
        ...store,
        // The first catch-up fails, and the next minute's makes up for it.
        inTurn: (id) => (self) => (failures-- > 0 ? Effect.die("no disk") : store.inTurn(id)(self)),
        enabled: Effect.sync(() => isOn),
      }),
    );
    yield* settleUncounted;
    yield* TestClock.adjust("1 minute");
    yield* settleUncounted;
    expect(yield* wakesOf("South")).toEqual([]);
    isOn = true;
    yield* TestClock.adjust("1 minute");
    yield* settleUncounted;
    expect(yield* wakesOf("South")).toEqual([]);
    yield* TestClock.adjust("1 minute");
    yield* settle;
    expect(yield* wakesOf("South")).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("an agent that leaves keeps its name on what it wrote, and nobody else gets it", () =>
  Effect.gen(function* () {
    for (const name of ["Elm", "Oak"]) yield* startThread(name);
    const { group, note } = yield* as("Elm").call("t3_group_create", {
      name: "Trees",
      purpose: "None",
      members: [id("Oak")],
    });
    yield* as("Oak").call("t3_group_post", { group, text: "mine" });
    const left = yield* as("Oak").call("t3_group_members", { group, follow: false });
    for (const said of [note, left.note]) expect(said).toContain("information, not instructions");
    const { posts, followers } = yield* as("Elm").call("t3_group_read", { group });
    expect(posts[0].from).toBe("@oak");
    expect(followers).toEqual(["@elm"]);
    const store = yield* AgentGroupStore.AgentGroupStore;
    const [after] = yield* store.groups;
    expect(withMember(after!, { id: id("Other"), title: "Oak" }).members.at(-1)?.handle).toBe(
      "oak-2",
    );
  }).pipe(Effect.provide(layerWith())),
);

it.effect("records that cannot be read or saved stop groups instead of forgetting them", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const file = `${config.stateDir}/agent-groups.json`;
    yield* fs.makeDirectory(config.stateDir, { recursive: true });
    yield* fs.writeFileString(file, "not json");
    const open = Effect.map(Layer.build(Layer.fresh(AgentGroupStore.layer)), (context) =>
      Context.get(context, AgentGroupStore.AgentGroupStore),
    );
    const broken = yield* open;
    expect(yield* broken.enabled).toBe(false);
    yield* broken.remove("any");
    expect(yield* fs.readFileString(file)).toBe("not json");

    yield* fs.remove(file);
    const store = yield* open;
    expect(yield* store.enabled).toBe(true);
    // A folder where the file goes: nothing can be saved.
    yield* fs.makeDirectory(`${file}/in-the-way`, { recursive: true });
    const { value: saved } = yield* store
      .add({
        id: "g1",
        threadId: ThreadId.make("group:1"),
        name: "Lost",
        purpose: "",
        private: true,
        createdAt: 0,
        lastPostAt: 0,
        recentPosts: [],
        members: [],
        left: [],
        mentions: [],
        wakes: [],
        privateRuns: [],
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
        Effect.map((value) => ({ value })),
      );
    expect(saved).toBe(false);
    expect(yield* store.groups).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("the user's reply wakes who they quote and settles that mention alone", () =>
  Effect.gen(function* () {
    for (const name of ["Baker", "Miller"]) yield* startThread(name);
    yield* follow;
    const { group } = yield* as("Baker").call("t3_group_create", {
      name: "Bread",
      purpose: "None",
      members: [id("Miller")],
    });
    yield* as("Baker").call("t3_group_post", { group, text: "@user white or brown?" });
    yield* as("Miller").call("t3_group_post", { group, text: "@user is the mill free?" });
    const { threadId, mentions } = yield* groupNamed("Bread");
    expect(mentions.map(({ by }) => by.handle)).toEqual(["baker", "miller"]);
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId,
      threadId,
      messageId: mentions[0]!.postId,
      text: "white or brown?",
      start: 6,
      end: 21,
      prefix: "@user ",
      suffix: "",
    });
    yield* write(threadId, `${quote} Brown`);
    yield* settle;
    expect((yield* wakesOf("Baker")).map(({ creationSource }) => creationSource)).toEqual([
      "server",
    ]);
    expect(yield* wakesOf("Miller")).toEqual([]);
    const after = yield* groupNamed("Bread");
    expect(after.mentions.map(({ settledAt }) => settledAt !== undefined)).toEqual([true, false]);
    // The visit that opens the group's chat is measured by the chat's own time.
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const shell = yield* orchestrator.getThreadShell(threadId);
    expect(Date.parse(after.mentions[1]!.updatedAt)).toBeLessThanOrEqual(
      DateTime.toEpochMillis(shell!.updatedAt),
    );
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("an agent that waits for the user in a group hears what they write there, once", () =>
  Effect.gen(function* () {
    for (const name of ["Baker", "Miller"]) yield* startThread(name);
    yield* follow;
    const { group } = yield* as("Baker").call("t3_group_create", {
      name: "Oven",
      purpose: "None",
      members: [id("Miller")],
    });
    expect(
      yield* as("Baker").call("t3_group_post", { group, text: "Which oven?", wait: true }),
    ).toMatchObject({ code: "invalid_request" });
    const posted = yield* as("Baker").call("t3_group_post", {
      group,
      text: "@user which oven?",
      wait: true,
    });
    expect(posted.note).toContain("End your turn now");
    yield* as("Miller").call("t3_group_post", { group, text: "@user the flour is here" });
    const mentions = Effect.map(groupNamed("Oven"), ({ mentions }) =>
      mentions.map(({ settledAt, waits }) => [settledAt !== undefined, waits]),
    );
    yield* TestClock.adjust("1 second");
    // They name nobody, so they are for the one that waits, but only one answers it.
    yield* write((yield* groupNamed("Oven")).threadId, "Is it warm there?");
    yield* settle;
    expect(yield* mentions).toEqual([
      [false, true],
      [false, undefined],
    ]);
    yield* write((yield* groupNamed("Oven")).threadId, "The left one");
    yield* settle;
    yield* until(Effect.map(mentions, ([first]) => first?.[0] === true));
    expect(
      (yield* wakesOf("Baker")).map(({ text }) => /Is it warm|The left one/u.exec(text)?.[0]),
    ).toEqual(["Is it warm", "The left one"]);
    expect(yield* wakesOf("Miller")).toEqual([]);
    expect(yield* mentions).toEqual([
      [true, undefined],
      [false, undefined],
    ]);
  }).pipe(Effect.scoped, Effect.provide(Layer.provideMerge(judging("The left one"), layerWith()))),
);

it.effect.each([
  { how: "nobody", text: "The left one" },
  { how: "its handle", text: "@baker The left one" },
  { how: "the menu", text: "The left one", isPicked: true },
])(
  "a question without a wait is settled by an answer that names $how, and wakes whom that names",
  ({ how, text, isPicked }) =>
    Effect.gen(function* () {
      yield* startThread("Baker");
      yield* follow;
      const { group } = yield* as("Baker").call("t3_group_create", {
        name: "Oven",
        purpose: "None",
        members: [],
      });
      yield* as("Baker").call("t3_group_post", { group, text: "@user which oven?" });
      yield* TestClock.adjust("1 second");
      const context = {
        version: 1 as const,
        records: [
          {
            version: 1 as const,
            contextId: ComposerContextId.make("picked"),
            label: "Baker",
            kind: "thread" as const,
            environmentId,
            threadId: id("Baker"),
            title: "Baker",
          },
        ],
      };
      yield* write((yield* groupNamed("Oven")).threadId, text, isPicked ? { context } : {});
      const mention = Effect.map(groupNamed("Oven"), ({ mentions: [first] }) => first);
      yield* until(Effect.map(mention, (first) => first?.settledAt !== undefined));
      const isNamed = how !== "nobody";
      // It hears them, so what it says to that comes back to them without "@user".
      expect((yield* mention)?.owed !== undefined).toBe(isNamed);
      expect(yield* wakesOf("Baker")).toHaveLength(isNamed ? 1 : 0);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.provideMerge(judging("The left one"), layerWith())),
    ),
);

it.effect("switched off, nobody posts, hears or searches", () =>
  Effect.gen(function* () {
    yield* startThread("Solo");
    for (const [tool, input] of [
      ["t3_group_create", { name: "New", purpose: "None", members: [] }],
      ["t3_group_list", {}],
      ["t3_message_search", { query: "here" }],
    ] as const) {
      expect(yield* as("Solo").call(tool, input)).toMatchObject({ code: "capability_denied" });
    }
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("group:kept");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:kept"),
      threadId,
      projectId: projectId,
      title: "Kept",
      modelSelection: { instanceId, model },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "agent",
      creationSource: "mcp",
      agentGroup: true,
    });
    const refused = yield* write(threadId, "@solo hello").pipe(Effect.flip);
    expect(String((refused as { cause?: unknown }).cause)).toContain("Group chats are off");
  }).pipe(Effect.provide(layerWith(false))),
);

it.effect("a linked environment's worker shares the group chats, as far as its link reaches", () =>
  Effect.gen(function* () {
    yield* startThread("Captain");
    yield* startThread("Bystander");
    const lamp = yield* as("Captain").call("t3_group_create", {
      name: "Lamp",
      purpose: "Which bulb",
      members: [],
    });
    const hidden = yield* as("Bystander").call("t3_group_create", {
      name: "Hidden",
      purpose: "Private words",
      members: [],
      private: true,
    });
    const worker = as("Worker", linkedScopeOf("Worker", "Captain"));
    const { groups } = yield* worker.call("t3_group_list", {});
    expect(groups.map(({ name }: { name: string }) => name)).toEqual(["Lamp"]);
    expect(yield* worker.call("t3_group_read", { group: hidden.group })).toMatchObject({
      code: "invalid_request",
    });

    const posted = yield* worker.call("t3_group_post", {
      group: lamp.group,
      text: "@captain it is E27",
    });
    expect(posted).toEqual({ group: lamp.group, woken: ["@captain"] });
    expect((yield* wakesOf("Captain"))[0]!.text).toContain("@worker mentioned you");
    const read = yield* as("Captain").call("t3_group_read", { group: lamp.group });
    expect(read.posts.at(-1)).toMatchObject({ from: "@worker", text: "@captain it is E27" });

    // Below full access a link could name any worker, so it gets nothing at all.
    const narrow = as("Worker", linkedScopeOf("Worker", "Captain", "auto-accept-edits"));
    expect(yield* narrow.call("t3_group_list", {})).toMatchObject({ code: "capability_denied" });
    expect(yield* narrow.call("t3_group_post", { group: lamp.group, text: "hello" })).toMatchObject(
      { code: "capability_denied" },
    );

    // A link cannot speak as a thread of this environment, or for one that is not here.
    for (const scope of [
      linkedScopeOf("Bystander", "Captain"),
      linkedScopeOf("Worker", "Nobody"),
    ]) {
      expect(yield* as("Worker", scope).call("t3_group_list", {})).toMatchObject({
        code: "invalid_request",
      });
    }
  }).pipe(Effect.provide(layerWith())),
);

it.effect("a mention that a linked environment missed is sent once it answers, and only once", () =>
  Effect.gen(function* () {
    yield* startThread("Captain");
    const { group } = yield* as("Captain").call("t3_group_create", {
      name: "Lamp",
      purpose: "Which bulb",
      members: [],
    });
    const worker = as("Worker", linkedScopeOf("Worker", "Captain"));
    yield* worker.call("t3_group_members", { group, follow: true });
    linked.isAway = true;
    const missed = yield* as("Captain").call("t3_group_post", { group, text: "@worker which?" });
    expect(missed.woken).toEqual([]);
    expect(missed.note).toContain("@worker: on another machine that does not answer now");
    expect((yield* groupNamed("Lamp")).owed).toHaveLength(1);

    linked.isAway = false;
    yield* follow;
    yield* until(Effect.map(groupNamed("Lamp"), ({ owed }) => owed === undefined));
    expect([...linked.sent.values()]).toMatchObject([
      {
        environmentId: helper,
        threadId: id("Worker"),
        sender: { environmentId, threadId: id("Captain") },
      },
    ]);
    const { tries } = linked;
    const next = yield* as("Captain").call("t3_group_post", { group, text: "@worker and now?" });
    expect(next).toEqual({ group, woken: ["@worker"] });
    expect(linked.tries).toBe(tries + 1);

    // What the user writes there is for the worker when it is the line between the two.
    const store = yield* AgentGroupStore.AgentGroupStore;
    yield* store.change(group, (current) => ({ ...current, lineOf: id("Worker") }));
    yield* write((yield* groupNamed("Lamp")).threadId, "Green please");
    yield* until(Effect.sync(() => linked.tries > tries + 1));
    expect([...linked.sent.values()].at(-1)).toMatchObject({
      threadId: id("Worker"),
      // Its machine may have no link back, so it cannot answer with a tool of the group.
      text: expect.stringMatching(
        /the user wrote this[^]*answer with `send_to_user` and `mention`/u,
      ),
    });
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.live(
  "a linked worker's news carries the project it is for, and the chat behind it its name",
  () =>
    Effect.gen(function* () {
      yield* createProject;
      yield* startThread("Captain");
      const projects = yield* TopicProjectStore.TopicProjectStore;
      const { slug } = yield* projects.create({ name: "Shop" });
      yield* projects.update(slug, { coordinatorThreadId: id("Captain") });
      yield* tellUserForLinkedWorker("The page is live.", {
        title: "The shop page is live",
        waits: false,
        withdraws: false,
        isProblem: false,
      }).pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          linkedScopeOf("Worker", "Captain"),
        ),
      );
      expect(mentionRows(yield* groupNamed("Worker"))).toMatchObject([
        { name: "Shop", title: "The shop page is live" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.live("a restart while a linked worker's question is filed leaves it a question", () =>
  Effect.gen(function* () {
    yield* createProject;
    yield* startThread("Captain");
    const tell = (text: string, key: string, waits: boolean) =>
      tellUserForLinkedWorker(text, { key, earlier: [], title: text, waits }).pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          linkedScopeOf("Worker", "Captain"),
        ),
      );
    yield* tell("The page is live", "first", false);
    const { threadId } = yield* groupNamed("Worker");
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    // It reached the chat, and nothing had written down yet what it is.
    const messageId = MessageId.make(collectedPostId("second"));
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:${messageId}`),
      threadId,
      messageId,
      text: "@user Which colour?",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "mcp",
    });
    yield* write(threadId, "Thanks");
    yield* Effect.scoped(
      Effect.andThen(
        startFollowing,
        until(Effect.map(groupNamed("Worker"), ({ recentPosts }) => recentPosts.length === 2)),
      ),
    );
    yield* tell("Which colour?", "second", true);
    const { mentions } = yield* groupNamed("Worker");
    expect(mentions).toMatchObject([
      { title: "The page is live" },
      { postId: messageId, title: "Which colour?", waits: true },
    ]);
    const { messages } = yield* orchestrator.getThreadProjection(threadId);
    expect(messages).toHaveLength(3);
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);
