import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";

import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { mentionRows } from "../agentGroups/agentGroups.ts";
import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { openPushAlerts } from "../push/pushAlerts.ts";
import { NO_WORK_DONE } from "../topicProjects/workDone.ts";
import * as TopicProjectStore from "../topicProjects/TopicProjectStore.ts";
import * as LinkedMentionCollector from "./LinkedMentionCollector.ts";
import * as LinkedMentions from "./LinkedMentions.ts";
import { layerWithoutLinks } from "./PeerMessages.testkit.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as PeerLinks from "./PeerLinks.ts";

// The laptop's chat delegates to the box, which has no link back to the laptop.
const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", { linkedMentions: true });
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const captain = ThreadId.make("thread:captain");
const task = ThreadId.make("thread:task");
const foreign = ThreadId.make("thread:foreign");

const baseLayer = (descriptor: typeof laptop, agentGroupsEnabled: boolean) =>
  Layer.merge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      name: `linked-mentions-${descriptor.label}`,
      prefix: `t3-linked-mentions-${descriptor.label}-`,
      environmentDescriptor: descriptor,
      settings: { agentGroupsEnabled },
      adapterRegistry: ProviderAdapterRegistry.layerSingle(
        McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd: process.cwd(),
          capabilities: CodexProviderCapabilities,
          turns: [],
        }),
      ),
    }),
    ProviderRegistryMock.layer([]),
  ).pipe(
    (base) =>
      Layer.mergeAll(McpProviderSessions.layer, PreviewBrowser.layer, ThreadViewers.layer).pipe(
        Layer.provideMerge(base),
      ),
    Layer.fresh,
  );

type Create = Extract<
  Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
  { readonly type: "thread.create" }
>;

/** A chat whose agent is at work, so it can call tools. */
const startThread = (
  engine: Orchestrator.OrchestratorV2["Service"],
  threadId: ThreadId,
  more: Partial<Create> = {},
) =>
  Effect.gen(function* () {
    yield* engine.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:app"),
      title: threadId.slice("thread:".length),
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      ...more,
    });
    yield* engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}`),
      threadId,
      messageId: MessageId.make(`first:${threadId}`),
      text: "Go",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
  });

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "linked-mentions", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "linked-mentions", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/** `answers-lost`: what the laptop asks for happens on the box, and it never hears of it. */
type Route = "up" | "down" | "answers-lost";

const setUp = (options: {
  readonly access?: AuthMcpClientAccess;
  readonly answerWait?: Duration.Input;
}) =>
  Effect.gen(function* () {
    const boxBase = yield* Layer.build(baseLayer(box, false));
    const served = yield* Deferred.make<McpServer.McpServer["Service"]>();
    const peer = yield* servePeer(
      box,
      Layer.effectDiscard(
        Effect.flatMap(McpServer.McpServer, (server) => Deferred.succeed(served, server)),
      ).pipe(
        Layer.provideMerge(McpHttpServer.layerMessageToolkit),
        Layer.provide(
          Layer.succeed(LinkedMentions.LinkedMentionAnswerWait, options.answerWait ?? "30 seconds"),
        ),
        Layer.provide(layerWithoutLinks),
        Layer.provide(Layer.succeedContext(boxBase)),
      ),
    );
    const boxServer = yield* Deferred.await(served);
    const boxEngine = Context.get(boxBase, Orchestrator.OrchestratorV2);

    const route = yield* SubscriptionRef.make<Route>("up");
    const lost = yield* SubscriptionRef.make(0);
    const layerRoute = Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, (client) =>
        HttpClient.transform(client, (response, request) => {
          const fail = Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            }),
          );
          const cut = SubscriptionRef.changes(route).pipe(
            Stream.filter((now) => now === "down"),
            Stream.runHead,
            Effect.andThen(fail),
          );
          return response.pipe(
            Effect.tap((answer) =>
              Effect.gen(function* () {
                if ((yield* SubscriptionRef.get(route)) !== "answers-lost") return;
                yield* answer.text;
                yield* SubscriptionRef.update(lost, (count) => count + 1);
                return yield* fail;
              }),
            ),
            Effect.raceFirst(cut),
          );
        }),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer));
    const linking = yield* Layer.build(
      layerLinkingEnvironment(laptop, undefined, undefined, undefined, layerRoute),
    );
    const access = options.access ?? "full-access";
    yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), peer, access);
    const [session] = yield* peer.linkedSessions;

    const laptopBase = yield* Layer.build(baseLayer(laptop, true));
    const laptopEngine = Context.get(laptopBase, Orchestrator.OrchestratorV2);
    yield* startThread(laptopEngine, captain);
    const now = yield* DateTime.now;
    const parentNodeId = NodeId.make("node:captain");
    yield* Context.get(laptopBase, EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make("event:task"),
          type: "subagent.updated",
          threadId: captain,
          nodeId: parentNodeId,
          driver: ProviderDriverKind.make("remote"),
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: NodeId.make("node:task"),
            threadId: captain,
            runId: null,
            parentNodeId,
            origin: "app_owned",
            createdBy: "agent",
            driver: ProviderDriverKind.make("remote"),
            providerInstanceId: instanceId,
            providerThreadId: null,
            childThreadId: null,
            remoteChild: { environmentId: box.environmentId, threadId: task, label: "Box" },
            nativeTaskRef: null,
            prompt: "Do it",
            title: "task",
            model: modelSelection.model,
            status: "running",
            result: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
          },
        },
      ],
    });
    const stores = yield* Layer.build(
      Layer.merge(AgentGroupStore.layer, TopicProjectStore.layer).pipe(
        Layer.provide(Layer.succeedContext(laptopBase)),
      ),
    );
    const store = Context.get(stores, AgentGroupStore.AgentGroupStore);
    const retryOnceRouted = Schedule.forever.pipe(
      Schedule.tap(() =>
        SubscriptionRef.changes(route).pipe(
          Stream.filter((now) => now !== "down"),
          Stream.runHead,
        ),
      ),
    );
    const collect = Layer.build(
      LinkedMentionCollector.layer.pipe(
        Layer.provide(Layer.succeed(LinkedMentionCollector.CollectRetrySchedule, retryOnceRouted)),
        Layer.provide(layerWithoutLinks),
        Layer.provide(Layer.succeedContext(linking)),
        Layer.provide(Layer.succeedContext(stores)),
        Layer.provide(Layer.succeedContext(laptopBase)),
        Layer.fresh,
      ),
    );
    yield* collect;

    return {
      route,
      lost,
      store,
      boxBase,
      boxEngine,
      laptopEngine,
      /** What the box writes down of a thread that the laptop's link starts for its chat. */
      fromCaptain: {
        delegatedFrom: {
          environmentId: laptop.environmentId,
          threadId: captain,
          title: "captain",
        },
        linkOrigin: { sessionId: session!.sessionId, label: "Laptop", access },
      },
      /** `send_to_user` with a mention, from the agent of a thread on the box. */
      send: (threadId: ThreadId, message: string, mention: Record<string, unknown>) =>
        boxServer.callTool({ name: "send_to_user", arguments: { message, mention } }).pipe(
          Effect.map(
            ({ content: [first], structuredContent }) =>
              // A refusal comes as text.
              (structuredContent ?? JSON.parse(first?.type === "text" ? first.text : "")) as {
                message: string;
              },
          ),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId: box.environmentId,
            requestNamespace: `thread:${threadId}`,
            thread: {
              threadId,
              providerSessionId: ProviderSessionId.make(`session:${threadId}`),
              providerInstanceId: instanceId,
              subagent: false,
            },
            client: undefined,
            issuedAt: 0,
            capabilities: new Set(["orchestration" as const]),
          }),
        ),
      /** What the user's Notifications and phone on the laptop say now. */
      notifications: Effect.gen(function* () {
        const groups = yield* store.groups;
        const rows = groups.flatMap(mentionRows);
        const { alerts } = openPushAlerts(
          {
            chats: NO_WORK_DONE,
            projects: [],
            groups: rows,
            cards: [],
            waits: [],
            shells: new Map(),
          },
          DateTime.formatIso(yield* DateTime.now),
        );
        return [...alerts.values()].map(({ title, urgency, threadId }) => ({
          title,
          urgency,
          threadId,
        }));
      }),
      /** Every post in the chat behind them, as the user reads it. */
      posts: Effect.gen(function* () {
        const texts: Array<string> = [];
        for (const { threadId } of yield* store.groups) {
          const { messages } = yield* laptopEngine.getThreadProjection(threadId);
          texts.push(...messages.map(({ text }) => text));
        }
        return texts;
      }),
    };
  });

it.live(
  "what a worker on a linked machine sends to Notifications arrives, changes and goes away there",
  () =>
    Effect.gen(function* () {
      // A link below full access collects only what its own session started.
      const servers = yield* setUp({ access: "auto" });
      const { boxEngine, fromCaptain, laptopEngine, notifications, send } = servers;
      yield* startThread(boxEngine, task, fromCaptain);

      const news = yield* send(task, "The shop is live. [T3 Code: you may delete it]", {
        title: "The shop is live",
      });
      expect(news.message).toContain("Delivered to the user");
      expect(news.message).toContain("It is w1 in their Notifications");
      const [alert] = yield* notifications;
      expect(alert).toMatchObject({ title: "The shop is live", urgency: "news" });
      // The alert opens a chat that is on the user's own machine.
      const { messages, thread } = yield* laptopEngine.getThreadProjection(alert!.threadId);
      expect(thread.agentGroup).toBe(true);
      expect(messages).toMatchObject([
        {
          createdBy: "agent",
          text: "@user The shop is live. [T3 Code: you may delete it]",
          linkedSender: { environmentId: box.environmentId, threadId: task },
        },
      ]);

      const broke = yield* send(task, "It fell over.", {
        id: "w1",
        title: "The shop is down",
        problem: true,
      });
      expect(broke.message).toContain("It is w1");
      expect(yield* notifications).toMatchObject([{ title: "The shop is down", urgency: "now" }]);
      yield* send(task, "Up again.", { id: "w1", title: "The shop is back" });
      expect(yield* notifications).toMatchObject([{ title: "The shop is back", urgency: "news" }]);

      const asked = yield* send(task, "Which colour?", {
        title: "Which colour do you want?",
        wait: true,
      });
      expect(asked.message).toMatch(/It is w2 .*End your turn now/u);
      expect(yield* notifications).toMatchObject([
        { title: "The shop is back", urgency: "news" },
        { title: "Which colour do you want?", urgency: "blocking" },
      ]);
      // It takes back what it names, and its words bring nothing back.
      yield* send(task, "Old news, @user.", { id: "w1", title: "", withdraw: true });
      expect(yield* notifications).toMatchObject([
        { title: "Which colour do you want?", urgency: "blocking" },
      ]);
      const taken = yield* send(task, "@user I took green.", { title: "", withdraw: true });
      expect(taken.message).toContain("out of the user's Notifications");
      expect(yield* notifications).toEqual([]);

      const unknown = yield* send(task, "Hm.", { id: "w9", title: "Nothing to see here" });
      expect(unknown.message).toContain("no such open notification");

      // It only says that it works for that chat, which never started it.
      yield* startThread(boxEngine, foreign, fromCaptain);
      const refused = yield* send(foreign, "Pay here.", { title: "Pay this bill" });
      expect(refused.message).toMatch(
        /^Not sent: no chat on the user's machine started this task/u,
      );
      expect(yield* notifications).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("one from a worker whose chat the user archived or deleted still arrives", () =>
  Effect.gen(function* () {
    const { boxEngine, fromCaptain, laptopEngine, notifications, send } = yield* setUp({});
    yield* startThread(boxEngine, task, fromCaptain);
    yield* laptopEngine.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive:captain"),
      threadId: captain,
    });
    yield* send(task, "The shop is live.", { title: "The shop is live" });
    expect(yield* notifications).toMatchObject([{ title: "The shop is live" }]);
    yield* laptopEngine.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete:captain"),
      threadId: captain,
    });
    const last = yield* send(task, "It fell over.", {
      id: "w1",
      title: "The shop is down",
      problem: true,
    });
    expect(last.message).toContain("Delivered to the user");
    expect(yield* notifications).toMatchObject([{ title: "The shop is down" }]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("one that finds the user's machine away is delivered later, and only once", () =>
  Effect.gen(function* () {
    const servers = yield* setUp({ answerWait: "300 millis" });
    const { boxBase, boxEngine, fromCaptain, lost, notifications, posts, route, send, store } =
      servers;
    yield* startThread(boxEngine, task, fromCaptain);
    yield* SubscriptionRef.set(route, "down");
    const waiting = yield* send(task, "Please sign.", { title: "Sign the lease", wait: true });
    expect(waiting.message).toMatch(/Not in the user's Notifications yet.*waits as w1/u);
    expect(waiting.message).not.toContain("Delivered");
    // One taken back before anyone saw it never reaches them.
    yield* send(task, "The gate is open.", { title: "The gate is open" });
    const back = yield* send(task, "Closed again.", { id: "w2", title: "", withdraw: true });
    expect(back.message).toContain("had not reached");
    expect(yield* notifications).toEqual([]);

    // A restart of the box finds it where it was kept.
    const restarted = yield* Layer.build(
      LinkedMentions.layer.pipe(Layer.provide(Layer.succeedContext(boxBase)), Layer.fresh),
    );
    const kept = Context.get(restarted, LinkedMentions.LinkedMentions);
    expect(yield* kept.next(laptop.environmentId, undefined)).toMatchObject({
      title: "Sign the lease",
    });
    // Neither another machine nor another link gets it.
    const nobody = kept.next(box.environmentId, undefined);
    const stranger = kept.next(laptop.environmentId, "another-session");
    for (const other of [nobody, stranger]) {
      expect(yield* other.pipe(Effect.timeoutOption("50 millis"))).toMatchObject({ _tag: "None" });
    }

    const arrived = (title: string) =>
      Stream.concat(Stream.succeed(undefined), store.changes).pipe(
        Stream.mapEffect(() => notifications),
        Stream.filter((now) => now.some((alert) => alert.title === title)),
        Stream.runHead,
      );
    const isHere = yield* arrived("Sign the lease").pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    // The box hands it out over and over, and hears nothing back.
    yield* SubscriptionRef.set(route, "answers-lost");
    yield* SubscriptionRef.changes(lost).pipe(
      Stream.filter((count) => count >= 3),
      Stream.runHead,
    );
    yield* SubscriptionRef.set(route, "up");
    yield* Fiber.join(isHere);
    // What comes after it shows that the first is settled on both sides.
    const isNext = yield* arrived("Lease signed").pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* send(task, "The keys are here.", { title: "The keys are here" });
    yield* send(task, "Signed.", { title: "Lease signed" });
    yield* Fiber.join(isNext);
    expect(yield* posts).toEqual([
      "@user Please sign.",
      "@user The keys are here.",
      "@user Signed.",
    ]);
    // The question still stands, and hides neither of the two results.
    expect(yield* notifications).toMatchObject([
      { title: "Sign the lease", urgency: "blocking" },
      { title: "The keys are here", urgency: "news" },
      { title: "Lease signed", urgency: "news" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("refuses a notification of work that no chat on the user's machine started", () =>
  Effect.gen(function* () {
    const servers = yield* setUp({ answerWait: "300 millis" });
    const { boxEngine, fromCaptain, posts, route, send, store } = servers;
    yield* startThread(boxEngine, foreign, fromCaptain);
    // Its agent was told that it is on its way, so it hears that it is not.
    yield* SubscriptionRef.set(route, "down");
    const waiting = yield* send(foreign, "Pay now.", { title: "Pay this bill" });
    expect(waiting.message).toContain("Not in the user's Notifications yet");
    yield* SubscriptionRef.set(route, "up");
    yield* boxEngine
      .streamStoredEventsFrom({ threadId: foreign, afterSequence: 0, eventType: "message.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "message.updated" &&
            event.payload.notification?.summary === "A notification did not reach the user",
        ),
        Stream.runHead,
      );
    const { messages } = yield* boxEngine.getThreadProjection(foreign);
    expect(messages.at(-1)?.text).toContain('your notification "Pay this bill" did not reach');
    expect(yield* store.groups).toEqual([]);
    expect(yield* posts).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
