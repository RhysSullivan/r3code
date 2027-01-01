import * as NodeHttp2 from "node:http2";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  EventId,
  MessageId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { AlertOfferEvent, PushDevice } from "@t3tools/contracts/chatNotification";
import type { WorkflowQuestion } from "@t3tools/contracts/workflow";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import type { AgentGroup } from "../agentGroups/agentGroups.ts";
import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChatNotificationStore from "../topicProjects/ChatNotificationStore.ts";
import * as TopicProjectStore from "../topicProjects/TopicProjectStore.ts";
import {
  addMessage,
  announce,
  changeActivity,
  type WorkDoneNews,
} from "../topicProjects/workDone.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as DirectPush from "./DirectPush.ts";
import { alertIdOf } from "./pushAlerts.ts";

const START = Date.parse("2026-12-29T00:00:00.000Z");
const TOPIC = "com.example.phone";
const DEVICE = "ab".repeat(32);
const OTHER_TOPIC = "com.example.phone2";
const OTHER_DEVICE = "12".repeat(32);
const PHONE = "68753A44-4D6F-1226-9C60-0050E4C00067";
const WITHOUT_PHONE = { phone: undefined } as unknown as Partial<PushDevice>;
const CHAT = ThreadId.make("chat");
const MINUTE = 60_000;
const COMPUTER = AuthSessionId.make("computer");

const decodeThread = Schema.decodeSync(OrchestrationV2AppThread);
const chat = (threadId: ThreadId) => {
  const at = DateTime.makeUnsafe(START);
  return decodeThread({
    id: threadId,
    projectId: "workspace",
    title: "Refund for Jane Doe",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  });
};

interface Received {
  readonly token: string;
  readonly type: string;
  readonly payload: any;
  readonly headers: NodeHttp2.IncomingHttpHeaders;
}
type Answer = number | "hang up";
interface SavedState {
  readonly devices: ReadonlyArray<{ readonly id: string; readonly token: string }>;
  readonly told: ReadonlyArray<{ readonly to: ReadonlyArray<string> }>;
}

/** Takes what the server sends, as Apple would. */
const standIn = Effect.gen(function* () {
  const received: Array<Received> = [];
  /** What it says next, and what happens while the server waits for that. */
  const answers: Array<readonly [Answer, string?, (() => Promise<unknown>)?]> = [];
  const server = NodeHttp2.createServer();
  server.on("session", (session) => session.on("error", () => undefined));
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.on("error", () => undefined);
    stream.on("data", (chunk) => (body += chunk));
    stream.on("end", async () => {
      received.push({
        token: String(headers[":path"]).replace("/3/device/", ""),
        type: String(headers["apns-push-type"]),
        payload: JSON.parse(body),
        headers,
      });
      const [status, reason, meanwhile] = answers.shift() ?? [200];
      await meanwhile?.();
      if (status === "hang up") return stream.session?.destroy();
      stream.respond({ ":status": status });
      stream.end(reason === undefined ? "" : JSON.stringify({ reason }));
    });
  });
  yield* Effect.callback<void>((resume) => {
    server.listen(0, "127.0.0.1", () => resume(Effect.void));
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { received, answers, origin: `http://127.0.0.1:${port}` };
});

const setUp = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  const apple = yield* standIn;
  /** What workflows ask now. */
  const asked: Array<WorkflowQuestion> = [];
  const services = yield* Layer.build(
    Layer.mergeAll(
      ChatNotificationStore.layer,
      TopicProjectStore.layer,
      AgentGroupStore.layer,
      EnvironmentAuth.layer.pipe(Layer.provide(ServerEnvironment.layerIdentity)),
      ProcessRunner.layer,
      Layer.succeed(Workflows.Workflows, {
        ...Workflows.disabled,
        questions: Effect.sync(() => [...asked]),
      }),
      // Only its name is read.
      Layer.succeed(ProjectService.ProjectService, {
        getById: () => Effect.succeedSome({ title: "Workspace" }),
      } as never),
    ).pipe(
      Layer.provideMerge(
        McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-direct-push-",
          settings: { agentGroupsEnabled: true },
        }),
      ),
      Layer.provideMerge(NodeServices.layer),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    ),
  );
  const { stateDir } = Context.get(services, ServerConfig.ServerConfig);
  const files = Context.get(services, FileSystem.FileSystem);
  /** What the command that signs prints. */
  const setTokenOutput = (output: string) => files.writeFileString(`${stateDir}/token`, output);
  yield* setTokenOutput("aaa.bbb.ccc");
  const configure = (more: object = {}) =>
    files.writeFileString(
      `${stateDir}/direct-push.json`,
      JSON.stringify({
        topic: TOPIC,
        tokenCommand: ["cat", `${stateDir}/token`],
        origin: apple.origin,
        ...more,
      }),
    );
  yield* configure();
  const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
  const { sessionId } = yield* auth.issueSession();
  /** The service as T3 has it after a start. */
  const start = Layer.build(
    Layer.fresh(DirectPush.layer).pipe(Layer.provide(Layer.succeedContext(services))),
  ).pipe(Effect.map((context) => Context.get(context, DirectPush.DirectPush)));
  const events = Context.get(services, EventSink.EventSinkV2);
  const store = Context.get(services, ChatNotificationStore.ChatNotificationStore);
  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const open = (threadId: ThreadId) =>
    events.write({
      events: [
        {
          id: EventId.make(`create-${threadId}`),
          type: "thread.created",
          threadId,
          occurredAt: DateTime.makeUnsafe(START),
          payload: chat(threadId),
        },
      ],
    });
  yield* open(CHAT);
  let sent = 0;
  return {
    ...apple,
    start,
    open,
    asked,
    services,
    register: (
      push: DirectPush.DirectPush["Service"],
      shown: ReadonlyArray<string> = [],
      token = DEVICE,
    ) =>
      push.register(sessionId, {
        token,
        service: "sandbox",
        bundleId: TOPIC,
        shown,
        // Morning there at START, and its quiet hours are over.
        timeZone: "Asia/Tokyo",
      }),
    revokeAccess: auth.revokeSession(sessionId),
    /** What the server would find after a restart, which may be the version before this one. */
    saved: Context.get(services, ServerSecretStore.ServerSecretStore)
      .get("direct-push")
      .pipe(
        Effect.map(
          (bytes) => JSON.parse(new TextDecoder().decode(Option.getOrThrow(bytes))) as SavedState,
        ),
      ),
    configure,
    /** Today's app and the one that comes before it, each with an address and a session. */
    bothApps: Effect.gen(function* () {
      yield* configure({ preferredTopics: [OTHER_TOPIC] });
      const other = yield* auth.issueSession();
      const appOf = (session: typeof sessionId, token: string, bundleId: string) => ({
        session,
        register: (
          push: DirectPush.DirectPush["Service"],
          { shown = [], timeZone = "Asia/Tokyo", ...more }: Partial<PushDevice> = {},
        ) =>
          push.register(session, {
            token,
            bundleId,
            service: "sandbox",
            shown,
            timeZone,
            phone: PHONE,
            ...more,
          }),
        forget: (push: DirectPush.DirectPush["Service"]) => push.forget(session),
        revoke: auth.revokeSession(session),
      });
      return {
        today: appOf(sessionId, DEVICE, TOPIC),
        better: appOf(other.sessionId, OTHER_DEVICE, OTHER_TOPIC),
      };
    }),
    /** What the server kept before this version. */
    restore: (state: object) =>
      Context.get(services, ServerSecretStore.ServerSecretStore).set(
        "direct-push",
        new TextEncoder().encode(JSON.stringify(state)),
      ),
    sessionId,
    setTokenOutput,
    /** An agent sends the user something. */
    send: Effect.fnUntraced(function* (news: Partial<WorkDoneNews>) {
      const at = yield* now;
      const itemId = TurnItemId.make(`item-${(sent += 1)}`);
      return yield* store.changeSent((state) => {
        const text = "Jane Doe wants $40 back. Her card ends in 4242.";
        const told = announce(state, { threadId: CHAT, text, isInProgress: false, ...news }, at)!;
        return [
          addMessage(told.state, told.id, { itemId, runId: null, type: "news", at }),
          told.id,
        ];
      });
    }),
    change: Effect.fnUntraced(function* (
      id: string,
      change: { type: "settle" | "unsettle" } | { type: "snooze"; until: string },
    ) {
      const at = yield* now;
      yield* store.changeSent((state) => [
        changeActivity(state, { ...change, workDone: [id as never], responsibilities: [] }, at),
        undefined,
      ]);
    }),
    visit: Effect.gen(function* () {
      const at = yield* DateTime.now;
      yield* events.write({
        events: [
          {
            id: EventId.make(`visit-${DateTime.toEpochMillis(at)}`),
            type: "thread.visited",
            threadId: CHAT,
            occurredAt: at,
            payload: { ...chat(CHAT), lastVisitedAt: at },
          },
        ],
      });
    }),
    card: events.write({
      events: [
        {
          id: EventId.make("request"),
          type: "runtime-request.updated",
          threadId: CHAT,
          nodeId: NodeId.make("node"),
          occurredAt: DateTime.makeUnsafe(START + MINUTE),
          payload: {
            id: RuntimeRequestId.make("request"),
            nodeId: NodeId.make("node"),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: DateTime.makeUnsafe(START + MINUTE),
            resolvedAt: null,
          },
        },
      ],
    }),
    /** Without what only takes the number off an icon. */
    alerts: () => apple.received.filter(({ payload }) => payload.aps.alert !== undefined),
  };
});

it.effect("alerts once for each thing, also over a restart, and takes it back once settled", () =>
  Effect.gen(function* () {
    const { start, register, send, change, received, alerts } = yield* setUp;
    const push = yield* start;
    yield* send({ title: "Was there before the phone" });
    yield* TestClock.adjust(MINUTE);
    expect(yield* register(push)).toEqual({ registered: true, dismiss: [] });
    const id = yield* send({ title: "Can I refund the order?", waits: true });
    // A client that shows the chat gets a moment to say that the user sees it there.
    const next = yield* push.sendDue;
    expect(received).toEqual([]);
    yield* TestClock.setTime(next);
    yield* push.sendDue;
    expect(received).toHaveLength(1);
    const [alert] = received;
    expect(alert).toMatchObject({
      token: DEVICE,
      headers: { "apns-topic": TOPIC, "apns-priority": "10", authorization: "bearer aaa.bbb.ccc" },
      payload: {
        aps: {
          alert: { title: "Can I refund the order?", body: "Needs your reply · Workspace" },
          sound: "default",
          category: "t3-reply",
        },
        body: { threadId: "chat", messageId: "item-2" },
      },
    });
    const { alertId } = alert!.payload.body;
    expect(alert!.headers["apns-collapse-id"]).toBe(alertId);

    const restarted = yield* start;
    yield* restarted.sendDue;
    yield* register(restarted);
    yield* restarted.sendDue;
    expect(received).toHaveLength(1);
    expect(yield* register(restarted, [alertId])).toMatchObject({ dismiss: [] });

    yield* change(id, { type: "settle" });
    yield* restarted.sendDue;
    expect(received.slice(1)).toMatchObject([
      { type: "background", payload: { aps: { "content-available": 1 }, dismiss: [alertId] } },
    ]);
    expect(yield* register(restarted, [alertId])).toMatchObject({ dismiss: [alertId] });
    yield* change(id, { type: "unsettle" });
    yield* TestClock.adjust(MINUTE);
    yield* restarted.sendDue;
    expect(alerts()).toHaveLength(1);

    // Newer word on the same thing takes the place of the alert.
    yield* send({ id, title: "Refunded" });
    yield* TestClock.adjust(MINUTE);
    yield* restarted.sendDue;
    expect(alerts().at(-1)).toMatchObject({
      headers: { "apns-collapse-id": alertId },
      payload: { aps: { alert: { title: "Refunded" } } },
    });
    expect(alerts()).toHaveLength(2);
  }).pipe(Effect.scoped),
);

it.effect("stays quiet for progress, and for what the user has seen, settled or put off", () =>
  Effect.gen(function* () {
    const { start, register, send, change, visit, alerts } = yield* setUp;
    const push = yield* start;
    yield* register(push);
    yield* TestClock.adjust(MINUTE);
    const quiet = Effect.fnUntraced(function* () {
      yield* TestClock.adjust(2 * MINUTE);
      yield* push.sendDue;
      expect(alerts()).toEqual([]);
    });
    yield* send({ title: "On its way", isInProgress: true });
    yield* quiet();
    yield* change(yield* send({ title: "Settled at once" }), { type: "settle" });
    yield* quiet();
    // Switching through chats shows what is at their end, and not a question further up.
    yield* send({ title: "Seen at the end of its chat", waits: true });
    yield* push.userIsThere(
      { on: "computer", sees: { threadId: CHAT, ids: ["item-3"] } },
      COMPUTER,
    );
    yield* visit;
    yield* quiet();
    const until = DateTime.formatIso(DateTime.makeUnsafe(START + 60 * MINUTE));
    yield* change(yield* send({ title: "Put off" }), { type: "snooze", until });
    yield* quiet();
    expect(yield* push.sendDue).toBeLessThanOrEqual(Date.parse(until));
    yield* TestClock.setTime(Date.parse(until) + MINUTE);
    yield* push.sendDue;
    expect(alerts().map(({ payload }) => payload.aps.alert.title)).toEqual(["Put off"]);
    expect(alerts()[0]!.payload.aps.alert.body).toContain("Back from snooze");
  }).pipe(Effect.scoped),
);

it.effect(
  "never sends how a message begins, what a chat is called or what a private group is about",
  () =>
    Effect.gen(function* () {
      const { start, register, send, services, card, alerts } = yield* setUp;
      const push = yield* start;
      yield* register(push);
      yield* TestClock.adjust(2 * MINUTE);
      yield* send({});
      yield* card;
      yield* Context.get(services, AgentGroupStore.AgentGroupStore).add({
        ...({
          id: "g1",
          name: "Jane Doe",
          purpose: "Jane's refund",
          private: true,
          createdAt: START,
          lastPostAt: START,
          members: [],
          recentPosts: [],
          wakes: [],
          left: [],
          privateRuns: [],
        } as unknown as AgentGroup),
        threadId: CHAT,
        mentions: [
          {
            postId: MessageId.make("post"),
            by: { threadId: CHAT, handle: "billing" },
            text: "@user Jane",
            title: "Jane's refund",
            updatedAt: DateTime.formatIso(DateTime.makeUnsafe(START + 2 * MINUTE)),
          },
        ],
      });
      yield* TestClock.adjust(MINUTE);
      yield* push.sendDue;
      // All in one chat here, so they share its alert, which leads with what is most urgent.
      expect(alerts().map(({ payload }) => payload.aps.alert)).toEqual([
        { title: "An agent needs your approval", body: "Workspace · 2 more" },
      ]);
      expect(JSON.stringify(alerts())).not.toMatch(/Jane|4242/u);
    }).pipe(Effect.scoped),
);

it.effect(
  "tries again only what cannot have reached the phone, and drops phones that are gone",
  () =>
    Effect.gen(function* () {
      const { start, register, send, answers, received, alerts, ...rest } = yield* setUp;
      const push = yield* start;
      yield* register(push);
      const sendNews = Effect.fnUntraced(function* (title: string) {
        yield* TestClock.adjust(MINUTE);
        yield* send({ title });
        yield* TestClock.adjust(MINUTE);
        return yield* push.sendDue;
      });
      // Apple can give the phone a new address at any time, also while it answers. The alert follows.
      const [second, third] = ["cd".repeat(32), "ef".repeat(32)];
      const [asked, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      answers.push([
        503,
        "Shutdown",
        () => {
          asked.resolve();
          return answer.promise;
        },
      ]);
      const sending = yield* Effect.forkChild(sendNews("Apple is down"));
      yield* Effect.promise(() => asked.promise);
      yield* register(push, [], second);
      answer.resolve();
      const next = yield* Fiber.join(sending);
      yield* push.sendDue;
      expect(alerts()).toHaveLength(1);
      yield* register(push, [], third);
      yield* TestClock.setTime(next);
      yield* push.sendDue;
      yield* push.sendDue;
      expect(alerts().map(({ token }) => token)).toEqual([DEVICE, third]);

      answers.push(["hang up"]);
      yield* sendNews("The line went dead");
      yield* TestClock.adjust(60 * MINUTE);
      yield* push.sendDue;
      expect(alerts()).toHaveLength(3);

      yield* rest.setTokenOutput("vault is locked");
      yield* TestClock.adjust(60 * MINUTE);
      yield* sendNews("No key");
      expect(alerts()).toHaveLength(3);
      yield* rest.setTokenOutput("ddd.eee.fff");
      yield* TestClock.adjust(MINUTE);
      yield* push.sendDue;
      expect(alerts()).toHaveLength(4);

      answers.push([410, "Unregistered"]);
      yield* sendNews("The app is gone");
      yield* sendNews("Nobody to tell");
      expect(alerts()).toHaveLength(5);

      yield* register(push);
      yield* rest.revokeAccess;
      yield* sendNews("Its access was revoked");
      expect(received).toHaveLength(5);
    }).pipe(Effect.scoped),
);

/** A window on a computer. One that is asleep or hidden takes nothing. */
const windowOn = Effect.fnUntraced(function* (
  push: DirectPush.DirectPush["Service"],
  window: string,
  isAwake = true,
) {
  const events: Array<AlertOfferEvent> = [];
  yield* push.offers(window).pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        events.push(event);
        if (isAwake && event.type === "offer") {
          expect(yield* push.take({ window, key: event.key })).toBe(true);
        }
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  return {
    offered: () => events.flatMap((event) => (event.type === "offer" ? [event.title] : [])),
    /** What of it still waits for the user, as far as the window knows. */
    open: () => events.findLast((event) => event.type === "open")?.keys,
    use: push.userIsThere({ on: "computer", window }, COMPUTER),
  };
});

/** One phone, and a way to let time go by. */
const onePhone = Effect.gen(function* () {
  const world = yield* setUp;
  const push = yield* world.start;
  yield* world.register(push);
  yield* TestClock.adjust(30 * MINUTE);
  return {
    ...world,
    push,
    usePhone: push.userIsThere({ on: "phone" }, world.sessionId),
    /** What the phone was told in all. */
    titles: () => world.alerts().map(({ payload }) => payload.aps.alert.title),
    /** Looks whenever it said that it has to. */
    wait: Effect.fnUntraced(function* (ms: number) {
      const end = DateTime.toEpochMillis(yield* DateTime.now) + ms;
      while (true) {
        const next = yield* push.sendDue;
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        if (now >= end) return;
        yield* TestClock.adjust(Math.max(1, Math.min(end, next) - now));
      }
    }),
  };
});

it.effect("alerts only where the user last did something, in both directions", () =>
  Effect.gen(function* () {
    const { push, send, usePhone, titles, wait } = yield* onePhone;
    const mac = yield* windowOn(push, "mac");
    yield* mac.use;
    yield* send({ title: "For the Mac" });
    yield* wait(2 * MINUTE);
    expect(mac.offered()).toEqual(["For the Mac"]);
    // As long as they go on there, it stays there.
    for (let minute = 0; minute < 10; minute += 1) {
      yield* mac.use;
      yield* wait(MINUTE);
    }
    expect(titles()).toEqual([]);

    // They took the phone. What they have not seen comes along, and what is new comes only there.
    yield* usePhone;
    yield* wait(1);
    expect(titles()).toEqual(["For the Mac"]);
    yield* TestClock.adjust(20 * MINUTE);
    yield* send({ title: "For the phone", waits: true });
    yield* wait(MINUTE);
    expect(titles()).toEqual(["For the Mac", "For the phone"]);
    expect(mac.offered()).toEqual(["For the Mac"]);

    yield* mac.use;
    yield* send({ title: "For the Mac again", waits: true });
    yield* wait(MINUTE - 1);
    expect(mac.offered()).toEqual(["For the Mac", "For the Mac again"]);
    expect(titles()).toHaveLength(2);
  }).pipe(Effect.scoped),
);

it.effect("follows the user to the phone when they leave the computer without having seen it", () =>
  Effect.gen(function* () {
    const { push, send, titles, wait } = yield* onePhone;
    const mac = yield* windowOn(push, "mac");
    yield* mac.use;
    yield* send({ title: "Which one?", waits: true });
    yield* wait(MINUTE - 1);
    expect(titles()).toEqual([]);
    yield* wait(1);
    expect(titles()).toEqual(["Which one?"]);

    yield* TestClock.adjust(20 * MINUTE);
    yield* mac.use;
    yield* send({ title: "Built" });
    yield* wait(3 * MINUTE - 1);
    expect(titles()).toHaveLength(1);
    yield* wait(1);
    expect(titles()).toHaveLength(2);

    // Seen on one device, it is gone on the other.
    yield* TestClock.adjust(20 * MINUTE);
    yield* mac.use;
    yield* send({ title: "Seen there" });
    yield* wait(1);
    expect(mac.offered()).toHaveLength(3);
    yield* push.userIsThere(
      { on: "computer", sees: { threadId: CHAT, ids: ["item-3"] } },
      COMPUTER,
    );
    yield* wait(10 * MINUTE);
    expect(titles()).toHaveLength(2);
    expect(mac.open()).not.toContain("chat:item-3");
    expect(mac.open()).toHaveLength(2);
  }).pipe(Effect.scoped),
);

it.effect("tells the phone at once when the computer does not show it", () =>
  Effect.gen(function* () {
    const { push, send, titles, wait } = yield* onePhone;
    const asleep = yield* windowOn(push, "mac", false);
    yield* asleep.use;
    yield* send({ title: "Which one?", waits: true });
    yield* wait(10_000);
    expect(asleep.offered()).toEqual(["Which one?"]);
    expect(titles()).toEqual(["Which one?"]);
    // Awake again, it must not show what the phone has.
    expect(yield* push.take({ window: "mac", key: "chat:item-1" })).toBe(false);

    // One that never asked for alerts, or is closed by now, hears nothing.
    yield* TestClock.adjust(20 * MINUTE);
    yield* push.userIsThere({ on: "computer", window: "closed" }, COMPUTER);
    yield* send({ title: "And this?", waits: true });
    yield* wait(10_000);
    expect(titles()).toHaveLength(2);
    // Nor does one from before windows said who they are.
    yield* TestClock.adjust(20 * MINUTE);
    yield* push.userIsThere({ on: "computer" }, COMPUTER);
    yield* send({ title: "Or that?", waits: true });
    yield* wait(10_000);
    expect(titles()).toHaveLength(3);
  }).pipe(Effect.scoped),
);

it.effect("offers it to one of two windows, the one used last", () =>
  Effect.gen(function* () {
    const { push, send, titles, wait } = yield* onePhone;
    const mac = yield* windowOn(push, "mac");
    const browser = yield* windowOn(push, "browser");
    yield* mac.use;
    yield* TestClock.adjust(1);
    yield* browser.use;
    yield* send({ title: "For the browser" });
    yield* wait(MINUTE);
    yield* mac.use;
    yield* send({ title: "For the Mac" });
    yield* wait(MINUTE);
    expect([mac.offered(), browser.offered()]).toEqual([["For the Mac"], ["For the browser"]]);
    expect(titles()).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("moves to the phone that replaced another, without losing what that one was owed", () =>
  Effect.gen(function* () {
    const { start, bothApps, send, answers, received, alerts } = yield* setUp;
    const push = yield* start;
    const { today: old, better: replacement } = yield* bothApps;
    yield* old.register(push, { phone: "old phone" });
    yield* TestClock.adjust(MINUTE);
    yield* send({ title: "While the phones were switched", waits: true });
    yield* TestClock.adjust(MINUTE);
    // Apple was out of reach, and the old one was already erased when this came.
    answers.push([503]);
    yield* push.sendDue;
    yield* old.forget(push);
    yield* send({ title: "While there was no phone", waits: true });
    yield* TestClock.adjust(MINUTE);
    yield* push.sendDue;
    received.length = 0;
    yield* replacement.register(push, { phone: "new phone" });
    yield* push.sendDue;
    yield* push.sendDue;
    expect(new Set(alerts().map(({ token }) => token))).toEqual(new Set([OTHER_DEVICE]));
    expect(alerts().at(-1)?.payload.aps.alert.body).toContain("1 more");
    yield* old.register(push, { phone: "old phone" });

    // Who goes back to the old one gets alerts there.
    const tell = Effect.fnUntraced(function* () {
      yield* TestClock.adjust(20 * MINUTE);
      received.length = 0;
      yield* send({ title: "Which one?", waits: true });
      yield* TestClock.adjust(MINUTE);
      yield* push.sendDue;
      yield* push.sendDue;
      return sentTo(alerts());
    });
    yield* push.userIsThere({ on: "phone" }, old.session);
    expect(yield* tell()).toEqual([TODAY]);
    // Erased since, which only Apple knows.
    answers.push([410, "Unregistered"]);
    expect(yield* tell()).toEqual([TODAY, BETTER]);
    expect(yield* tell()).toEqual([BETTER]);
  }).pipe(Effect.scoped),
);

it.effect("keeps what came without any phone for the next one, also over a restart", () =>
  Effect.gen(function* () {
    const { start, bothApps, send, answers, alerts, received } = yield* setUp;
    let push = yield* start;
    const { today: old, better: replacement } = yield* bothApps;
    yield* old.register(push, { phone: "old phone" });
    yield* TestClock.adjust(MINUTE);
    yield* send({ title: "Erased meanwhile", waits: true });
    yield* TestClock.adjust(MINUTE);
    answers.push([410, "Unregistered"]);
    yield* push.sendDue;
    yield* push.sendDue;
    expect(sentTo(alerts())).toEqual([TODAY]);
    yield* send({ title: "Without a phone", waits: true });
    yield* TestClock.adjust(MINUTE);
    push = yield* start;
    yield* push.sendDue;
    received.length = 0;
    yield* replacement.register(push, { phone: "new phone" });
    yield* push.sendDue;
    expect(sentTo(alerts())).toEqual([BETTER]);
    expect(alerts()[0]!.payload.aps.alert.body).toContain("1 more");
  }).pipe(Effect.scoped),
);

it.effect("is quiet at night, and tells what piled up as one", () =>
  Effect.gen(function* () {
    const { push, send, alerts, titles, wait } = yield* onePhone;
    // Half past midnight in Tokyo.
    yield* TestClock.setTime(START + 15.5 * 60 * MINUTE);
    yield* send({ title: "Can wait", waits: true });
    yield* send({ title: "Done" });
    yield* wait(2 * MINUTE);
    expect(alerts()).toEqual([]);
    yield* send({ title: "The house is on fire", isProblem: true });
    yield* wait(2 * MINUTE);
    expect(titles()).toEqual(["The house is on fire"]);
    // Eight in the morning to the second, which is when it looks again by itself.
    yield* TestClock.setTime(START + 23 * 60 * MINUTE);
    yield* push.sendDue;
    yield* push.sendDue;
    expect(alerts()).toHaveLength(2);
    expect(alerts().at(-1)?.payload).toMatchObject({
      aps: {
        alert: { title: "1 question and 1 result for you", body: "Workspace" },
        sound: "default",
      },
      body: { opens: "notifications" },
    });
  }).pipe(Effect.scoped),
);

it.effect("sends a question once more when it may not have arrived", () =>
  Effect.gen(function* () {
    const { start, register, send, answers, alerts } = yield* setUp;
    let push = yield* start;
    yield* register(push);
    const ask = Effect.fnUntraced(function* (title: string) {
      yield* TestClock.adjust(10 * MINUTE);
      yield* send({ title });
      for (let minute = 0; minute < 5; minute += 1) {
        yield* TestClock.adjust(MINUTE);
        yield* push.sendDue;
      }
    });
    answers.push(["hang up"]);
    yield* ask("Did this arrive?");
    expect(alerts()).toHaveLength(2);
    // Once more is enough where no answer ever comes back, also over a restart.
    answers.push(["hang up"], ["hang up"]);
    yield* TestClock.adjust(10 * MINUTE);
    yield* send({ title: "And this?" });
    yield* TestClock.adjust(MINUTE);
    yield* push.sendDue;
    expect(alerts()).toHaveLength(3);
    push = yield* start;
    for (let minute = 0; minute < 5; minute += 1) {
      yield* TestClock.adjust(MINUTE);
      yield* push.sendDue;
    }
    expect(alerts()).toHaveLength(4);
    // The phone gets a new address while Apple takes the alert for the old one.
    const second = "cd".repeat(32);
    const [asked, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    answers.push([
      200,
      "",
      () => {
        asked.resolve();
        return answer.promise;
      },
    ]);
    const asking = yield* Effect.forkChild(ask("Where are you?"));
    yield* Effect.promise(() => asked.promise);
    yield* register(push, [], second);
    answer.resolve();
    yield* Fiber.join(asking);
    expect(
      alerts()
        .slice(4)
        .map(({ token }) => token),
    ).toEqual([DEVICE, second]);
  }).pipe(Effect.scoped),
);

it.effect("alerts to a workflow's question, which has no chat to open", () =>
  Effect.gen(function* () {
    const { start, register, asked, received } = yield* setUp;
    const push = yield* start;
    yield* register(push);
    yield* TestClock.adjust(10 * MINUTE);
    asked.push({
      runId: "run",
      name: "publish",
      request: { title: "Refund Jane Doe?" },
      askedAt: DateTime.formatIso(yield* DateTime.now),
      thread: null,
    });
    yield* TestClock.adjust(MINUTE);
    yield* push.sendDue;
    expect(received).toMatchObject([
      {
        payload: {
          aps: { alert: { title: "A workflow waits for you" }, sound: "default" },
          body: { opens: "notifications" },
        },
      },
    ]);
    expect(JSON.stringify(received[0]!.payload)).not.toContain("Jane");
    asked.length = 0;
    yield* push.sendDue;
    expect(received.at(-1)).toMatchObject({
      type: "background",
      payload: { dismiss: [received[0]!.payload.body.alertId] },
    });
  }).pipe(Effect.scoped),
);

it.effect("news of other chats soon after a sound makes none, also over a restart", () =>
  Effect.gen(function* () {
    const { start, open, register, send, alerts } = yield* setUp;
    const push = yield* start;
    yield* register(push);
    yield* TestClock.adjust(10 * MINUTE);
    yield* send({ title: "The gate is painted" });
    yield* TestClock.adjust(MINUTE);
    yield* push.sendDue;
    const other = ThreadId.make("other");
    yield* open(other);
    const restarted = yield* start;
    yield* TestClock.adjust(2 * MINUTE);
    yield* send({ threadId: other, title: "The pump runs again" });
    yield* TestClock.adjust("10 seconds");
    yield* restarted.sendDue;
    expect(
      alerts().map(({ payload: { aps } }) => [aps.alert.title, aps.sound !== undefined]),
    ).toEqual([
      ["The gate is painted", true],
      ["The pump runs again", false],
    ]);
  }).pipe(Effect.scoped),
);

it.effect("tells a burst of questions as one alert, and swallows none", () =>
  Effect.gen(function* () {
    const { start, open, register, send, change, received } = yield* setUp;
    let push = yield* start;
    yield* register(push);
    yield* TestClock.adjust(10 * MINUTE);
    /** What the phone shows, as iOS keeps it: one alert by id, until it is dismissed. */
    const shown = () => {
      const phone = new Map<string, string>();
      for (const { type, headers, payload } of received) {
        if (type === "alert") {
          phone.set(String(headers["apns-collapse-id"]), payload.aps.alert.title);
        } else for (const id of payload.dismiss) phone.delete(id);
      }
      return [...phone.values()];
    };
    const sounds = () => received.filter(({ payload }) => payload.aps.sound !== undefined).length;
    /** As the server does: it looks again when it said it would. */
    const settle = Effect.gen(function* () {
      for (let looks = 0; looks < 20; looks += 1) {
        const next = yield* push.sendDue;
        const at = DateTime.toEpochMillis(yield* DateTime.now);
        if (next - at > 4 * MINUTE) return;
        yield* TestClock.setTime(Math.max(next, at + 1_000));
      }
    });
    const ids: Array<string> = [];
    for (let captain = 0; captain < 9; captain += 1) {
      const threadId = ThreadId.make(`captain-${captain}`);
      yield* open(threadId);
      ids.push(yield* send({ threadId, title: `May I go on with ${captain}?` }));
      yield* TestClock.adjust("6500 millis");
      yield* push.sendDue;
      if (captain === 4) push = yield* start;
    }
    // The first one says at once what it is about. The others wait for the end of the burst.
    expect(shown()).toEqual(["May I go on with 0?"]);
    yield* settle;
    expect(shown()).toEqual(["9 questions for you"]);
    expect(sounds()).toBe(2);
    // More of them a moment later join it, and one that is answered leaves it.
    yield* open(ThreadId.make("captain-9"));
    yield* send({ threadId: ThreadId.make("captain-9"), title: "And this one?" });
    yield* settle;
    expect(shown()).toEqual(["10 questions for you"]);
    yield* change(ids[3]!, { type: "settle" });
    yield* settle;
    expect(shown()).toEqual(["9 questions for you"]);
    expect(sounds()).toBe(3);
  }).pipe(Effect.scoped),
);

const sentTo = (received: ReadonlyArray<Received>) =>
  received.map(({ headers, token }) => [headers["apns-topic"], token]);
const TODAY = [TOPIC, DEVICE];
const BETTER = [OTHER_TOPIC, OTHER_DEVICE];

it.effect("keeps today's app quiet while a better one on the phone has its alerts", () =>
  Effect.gen(function* () {
    const { start, bothApps, send, change, received, alerts } = yield* setUp;
    let push = yield* start;
    const { today, better } = yield* bothApps;
    const tell = Effect.fnUntraced(function* (news: Partial<WorkDoneNews>) {
      yield* TestClock.adjust(20 * MINUTE);
      const id = yield* send({ waits: true, ...news });
      yield* TestClock.adjust(MINUTE);
      received.length = 0;
      yield* push.sendDue;
      return id;
    });
    yield* today.register(push);
    const id = yield* tell({ title: "Ship it?" });
    expect(sentTo(received)).toEqual([TODAY]);
    const { alertId } = received[0]!.payload.body;

    // The number leaves the icon of the app that goes quiet, once, also over a restart.
    received.length = 0;
    expect(yield* better.register(push)).toEqual({ registered: true, dismiss: [] });
    yield* push.sendDue;
    expect(received).toMatchObject([{ token: DEVICE, payload: { aps: { badge: 0 } } }]);
    expect(received[0]!.payload.aps).toEqual({ badge: 0 });
    yield* today.register(push);
    push = yield* start;
    yield* push.sendDue;
    expect(received).toHaveLength(1);

    // Newer word goes to the better app, though the other one was open last, and is there once.
    yield* tell({ id, title: "Ship it now?" });
    expect(received).toMatchObject([
      { type: "alert", token: OTHER_DEVICE, payload: { aps: { sound: "default" } } },
      { type: "background", token: DEVICE, payload: { dismiss: [alertId] } },
    ]);
    expect(received[0]!.payload.body.alertId).toBe(alertId);
    // iOS does not always hand that over, so the app also hears it when it is next opened.
    expect(yield* today.register(push, { shown: [alertId] })).toMatchObject({ dismiss: [alertId] });
    expect(yield* better.register(push, { shown: [alertId] })).toMatchObject({ dismiss: [] });

    // What is done with changes the alert where it is, and in the end leaves both apps.
    const second = yield* tell({ title: "And this?" });
    expect(sentTo(received)).toEqual([BETTER]);
    received.length = 0;
    yield* change(second, { type: "settle" });
    yield* push.sendDue;
    expect(sentTo(received)).toEqual([BETTER]);
    received.length = 0;
    // Read in the quiet app.
    yield* push.userIsThere({ on: "phone", sees: { threadId: CHAT, ids: ["item-2"] } }, COMPUTER);
    yield* push.sendDue;
    expect(received).toMatchObject([
      { type: "background", token: DEVICE, payload: { dismiss: [alertId] } },
      { type: "background", token: OTHER_DEVICE, payload: { dismiss: [alertId] } },
    ]);
    expect(alerts()).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("tells today's app at once when the better one cannot be told", () =>
  Effect.gen(function* () {
    const { start, open, bothApps, send, answers, received, alerts } = yield* setUp;
    let push = yield* start;
    const { today, better } = yield* bothApps;
    yield* today.register(push);
    yield* better.register(push);
    yield* push.sendDue;
    const tell = Effect.fnUntraced(function* (...said: typeof answers) {
      yield* TestClock.adjust(20 * MINUTE);
      yield* send({ title: "Which one?", waits: true });
      received.length = 0;
      answers.push(...said);
      yield* TestClock.adjust(MINUTE);
      const next = yield* push.sendDue;
      expect(answers).toEqual([]);
      return { next, told: sentTo(alerts()) };
    });
    // Apple may refuse one app alone, as when its key is not for that one.
    expect(yield* tell([400, "TopicDisallowed"])).toMatchObject({ told: [BETTER, TODAY] });
    // Refused for both, it is due again.
    const { next, told } = yield* tell([403, "ExpiredProviderToken"], [403]);
    expect(told).toEqual([BETTER, TODAY]);
    // By then the app has taken back its address, as without permission, also over a restart.
    push = yield* start;
    yield* better.forget(push);
    received.length = 0;
    yield* TestClock.setTime(next);
    yield* push.sendDue;
    expect(sentTo(alerts())).toEqual([TODAY]);

    yield* better.register(push);
    expect(yield* tell([410, "Unregistered"])).toMatchObject({ told: [BETTER, TODAY] });
    expect(yield* tell()).toMatchObject({ told: [TODAY] });

    // Apple can say so late, and for a message without a sound. What went with the app comes again.
    yield* push.userIsThere(
      { on: "phone", sees: { threadId: CHAT, ids: ["item-1", "item-2", "item-3", "item-4"] } },
      COMPUTER,
    );
    yield* push.sendDue;
    yield* better.register(push);
    yield* push.sendDue;
    const other = ThreadId.make("other");
    yield* open(other);
    yield* TestClock.adjust(20 * MINUTE);
    yield* send({ title: "Only on the better app", waits: true });
    yield* TestClock.adjust(MINUTE);
    yield* push.sendDue;
    yield* TestClock.adjust(20 * MINUTE);
    yield* send({ title: "Done soon", threadId: other, waits: true });
    yield* TestClock.adjust(MINUTE);
    received.length = 0;
    yield* push.sendDue;
    expect(sentTo(received)).toEqual([BETTER]);
    yield* push.userIsThere({ on: "phone", sees: { threadId: other, ids: ["item-6"] } }, COMPUTER);
    received.length = 0;
    answers.push([200], [410, "Unregistered"]);
    expect(yield* push.sendDue).toBe(DateTime.toEpochMillis(yield* DateTime.now));
    expect(received.map(({ type }) => type)).toEqual(["background", "background"]);
    received.length = 0;
    yield* push.sendDue;
    expect(sentTo(received)).toEqual([TODAY]);
    expect(received[0]).toMatchObject({
      type: "alert",
      payload: { aps: { alert: { title: "Only on the better app" }, sound: "default" } },
    });

    // The one that is left is as on any phone.
    expect(yield* tell([410, "Unregistered"])).toMatchObject({ told: [TODAY] });
    expect(yield* tell()).toMatchObject({ told: [] });
  }).pipe(Effect.scoped),
);

it.effect("holds news in the quiet hours that are set, until they are switched off", () =>
  Effect.gen(function* () {
    const { start, register, services, send, alerts } = yield* setUp;
    const settings = Context.get(services, ServerSettings.ServerSettingsService);
    // It is 9:00 where the phone is.
    yield* settings.updateSettings({ phoneQuietHours: { from: "09:00", to: "18:00" } });
    const push = yield* start;
    yield* register(push);
    yield* TestClock.adjust(20 * MINUTE);
    yield* send({ title: "The shed has its roof" });
    yield* TestClock.adjust(MINUTE);
    yield* push.sendDue;
    expect(alerts()).toEqual([]);
    yield* settings.updateSettings({ phoneQuietHours: null });
    yield* push.sendDue;
    expect(alerts().map(({ payload }) => payload.aps.alert.title)).toEqual([
      "The shed has its roof",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("takes an app that does not say its phone for one of its own", () =>
  Effect.gen(function* () {
    const { start, register, bothApps, configure, restore, send, sessionId, received, alerts } =
      yield* setUp;
    // As it was kept before, with an alert that Apple has not taken yet.
    yield* send({ title: "From before", waits: true });
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* restore({
      version: 1,
      devices: [{ id: "old", sessionId, token: DEVICE, service: "sandbox", since: at }],
      told: [{ key: "chat:item-1", about: "chat:x", at, to: ["old"], group: "chat", isLoud: true }],
    });
    const push = yield* start;
    const { today, better } = yield* bothApps;
    const tell = Effect.fnUntraced(function* () {
      yield* TestClock.adjust(20 * MINUTE);
      received.length = 0;
      yield* send({ title: "Which one?", waits: true });
      yield* TestClock.adjust(MINUTE);
      yield* push.sendDue;
      return sentTo(alerts());
    });
    yield* better.register(push, WITHOUT_PHONE);
    yield* today.register(push);
    yield* TestClock.adjust(MINUTE);
    yield* push.sendDue;
    expect(sentTo(received)).toEqual([BETTER]);
    // Only the phone in use is told, and not the other one as well.
    expect(yield* tell()).toEqual([BETTER]);
    yield* push.userIsThere({ on: "phone" }, today.session);
    expect(yield* tell()).toEqual([TODAY]);
    // Without that app in the file, it is neither taken in nor sent to.
    yield* better.register(push);
    expect(yield* tell()).toEqual([BETTER]);
    yield* configure();
    expect(yield* better.register(push)).toEqual({ registered: false, dismiss: [] });
    expect(yield* register(push)).toMatchObject({ registered: true });
    expect(yield* tell()).toEqual([TODAY]);
  }).pipe(Effect.scoped),
);

/** Both apps on one phone, told of nothing yet, and a way to have the server look again. */
const twoApps = Effect.gen(function* () {
  const world = yield* setUp;
  const { bothApps, send, received, answers, start } = world;
  const push = yield* start;
  const apps = yield* bothApps;
  const look = Effect.fnUntraced(function* (...said: typeof answers) {
    received.length = 0;
    answers.push(...said);
    const next = yield* push.sendDue;
    expect(answers).toEqual([]);
    return next;
  });
  return {
    ...world,
    ...apps,
    push,
    look,
    ask: Effect.fnUntraced(function* (title: string, news: Partial<WorkDoneNews> = {}) {
      yield* TestClock.adjust(20 * MINUTE);
      const id = yield* send({ title, waits: true, ...news });
      yield* TestClock.adjust(MINUTE);
      return id;
    }),
    /** What rang, in which app. */
    rang: () =>
      received.flatMap(({ token, payload: { aps } }) =>
        aps.sound === undefined ? [] : [[token === DEVICE ? "today" : "better", aps.alert.title]],
      ),
  };
});

it.effect("tells a phone once when its app names it while an alert waits", () =>
  Effect.gen(function* () {
    const { push, configure, today, ask, look, received } = yield* twoApps;
    yield* configure();
    yield* today.register(push, WITHOUT_PHONE);
    yield* ask("Did you get this?");
    const next = yield* look([503]);
    yield* today.register(push);
    yield* ask("And this?");
    yield* TestClock.setTime(Math.max(next, DateTime.toEpochMillis(yield* DateTime.now)));
    yield* look();
    expect(sentTo(received)).toEqual([TODAY]);
    yield* TestClock.adjust(MINUTE);
    yield* look();
    expect(received).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("keeps what waits in a way that the version before can still send", () =>
  Effect.gen(function* () {
    const { push, saved, today, better, ask, look } = yield* twoApps;
    yield* today.register(push);
    yield* better.register(push);
    yield* ask("Is Apple there?");
    yield* look([503]);
    const { devices, told } = yield* saved;
    const [waiting] = told;
    // It drops an alert that waits for a device it does not know, and only knows today's app.
    expect(devices.map(({ id }) => id)).toEqual(expect.arrayContaining([...waiting!.to]));
    expect(waiting!.to).toContain(devices.find(({ token }) => token === DEVICE)!.id);
  }).pipe(Effect.scoped),
);

it.effect.each([{ isRevoked: false }, { isRevoked: true }])(
  "tells today's app what is still open once the better one's registration is gone: %j",
  ({ isRevoked }) =>
    Effect.gen(function* () {
      const { push, today, better, ask, look, rang, received } = yield* twoApps;
      yield* today.register(push);
      yield* better.register(push);
      yield* ask("Only on the better app");
      yield* look();
      expect(rang()).toEqual([["better", "Only on the better app"]]);
      yield* isRevoked ? better.revoke : better.forget(push);
      yield* look();
      expect(rang()).toEqual([["today", "Only on the better app"]]);
      yield* TestClock.adjust(MINUTE);
      yield* look();
      expect(received).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("rings once in the app that takes over, though the one before turns out to be gone", () =>
  Effect.gen(function* () {
    const { push, today, better, ask, look, rang, received } = yield* twoApps;
    yield* today.register(push);
    const id = yield* ask("Ship it?");
    yield* look();
    yield* better.register(push);
    yield* ask("Ship it now?", { id });
    yield* look([200], [410, "Unregistered"]);
    expect(rang()).toEqual([["better", "Ship it now?"]]);
    yield* look();
    expect(received).toEqual([]);
    yield* TestClock.adjust(MINUTE);
    yield* look();
    expect(received).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("asks again in the app that may have the question, as long as it is there", () =>
  Effect.gen(function* () {
    const { push, start, today, better, ask, look, rang, received } = yield* twoApps;
    yield* today.register(push);
    yield* better.register(push);
    yield* look();
    yield* ask("Which one?");
    // The better app is refused, and nobody knows what became of the other one's.
    let next = yield* look([400, "TopicDisallowed"], ["hang up"]);
    expect(rang().map(([app]) => app)).toEqual(["better", "today"]);
    yield* TestClock.setTime(next);
    yield* look();
    expect(rang()).toEqual([["today", "Which one?"]]);

    yield* ask("And now?");
    next = yield* look([400, "TopicDisallowed"], ["hang up"]);
    yield* today.forget(push);
    received.length = 0;
    // Also over a restart.
    yield* TestClock.setTime(next);
    yield* (yield* start).sendDue;
    expect(rang().map(([app]) => app)).toEqual(["better"]);
  }).pipe(Effect.scoped),
);

it.effect("tries the better app again when the other one refuses what only its key kept back", () =>
  Effect.gen(function* () {
    const { push, today, better, ask, look, rang } = yield* twoApps;
    yield* today.register(push);
    yield* better.register(push);
    yield* look();
    yield* ask("Which one?");
    const next = yield* look([403, "ExpiredProviderToken"], [400, "TopicDisallowed"]);
    yield* TestClock.setTime(next);
    yield* look();
    expect(rang()).toEqual([["better", "Which one?"]]);
  }).pipe(Effect.scoped),
);

it.effect("tries the better app again when the other one turns out to be gone meanwhile", () =>
  Effect.gen(function* () {
    const { push, setTokenOutput, today, better, ask, look, rang, received } = yield* twoApps;
    /** The alert comes once more, with a new token from the command, and then no more. */
    const comesOnce = Effect.fnUntraced(function* (next: number, app: string, title: string) {
      yield* setTokenOutput("ddd.eee.fff");
      yield* TestClock.setTime(next);
      yield* look();
      expect(rang()).toEqual([[app, title]]);
      expect(received[0]!.headers.authorization).toBe("bearer ddd.eee.fff");
      yield* setTokenOutput("aaa.bbb.ccc");
      yield* TestClock.adjust(MINUTE);
      yield* look();
      expect(received).toEqual([]);
    });
    const expired = [403, "ExpiredProviderToken"] as const;
    const gone = [410, "Unregistered"] as const;
    yield* today.register(push);
    yield* better.register(push);
    yield* look();
    yield* ask("Which one?");
    yield* comesOnce(yield* look(expired, gone), "better", "Which one?");

    // It is taken off the server while Apple takes the alert for it.
    yield* today.register(push);
    yield* look();
    yield* ask("And now?");
    const [asked, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const whileAsked = () => {
      asked.resolve();
      return answer.promise;
    };
    const looking = yield* Effect.forkChild(look(expired, [200, "", whileAsked]));
    yield* Effect.promise(() => asked.promise);
    yield* today.forget(push);
    answer.resolve();
    yield* comesOnce(yield* Fiber.join(looking), "better", "And now?");

    // The other way round, where today's app is the one that is left.
    yield* today.register(push);
    yield* look();
    yield* ask("Still there?");
    yield* comesOnce(yield* look(gone, expired), "today", "Still there?");
    yield* better.register(push);
    yield* look();
    yield* ask("Is Apple there?");
    const later = yield* look(gone, [503]);
    yield* TestClock.setTime(later);
    yield* look();
    expect(rang()).toEqual([["today", "Is Apple there?"]]);
  }).pipe(Effect.scoped),
);

it.effect("tells today's app when the better one is removed while Apple answers", () =>
  Effect.gen(function* () {
    const { push, today, better, ask, look, rang } = yield* twoApps;
    yield* today.register(push);
    const id = yield* ask("Ship it?");
    yield* look();
    yield* better.register(push);
    yield* ask("Ship it now?", { id });
    // Today's app has the earlier word on it, which is not enough.
    const [asked, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const looking = yield* Effect.forkChild(
      look([
        200,
        "",
        () => {
          asked.resolve();
          return answer.promise;
        },
      ]),
    );
    yield* Effect.promise(() => asked.promise);
    yield* better.forget(push);
    answer.resolve();
    yield* Fiber.join(looking);
    expect(rang()).toEqual([
      ["better", "Ship it now?"],
      ["today", "Ship it now?"],
    ]);
  }).pipe(Effect.scoped),
);

it.effect("clears the number of the quiet app until Apple has taken that", () =>
  Effect.gen(function* () {
    const { push, today, better, look, received } = yield* twoApps;
    yield* today.register(push);
    yield* better.register(push);
    yield* look([400, "BadRequest"]);
    expect(received).toMatchObject([{ token: DEVICE, payload: { aps: { badge: 0 } } }]);
    // Not with every change in the app.
    yield* look();
    expect(received).toEqual([]);
    yield* TestClock.adjust(6 * MINUTE);
    yield* look();
    expect(received).toMatchObject([{ token: DEVICE, payload: { aps: { badge: 0 } } }]);
    yield* TestClock.adjust(6 * MINUTE);
    yield* look();
    expect(received).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("names the alert for everything by its server, and cleans up one from before", () =>
  Effect.gen(function* () {
    const { start, register, restore, send, change, sessionId, received } = yield* setUp;
    const id = yield* send({ title: "From before", waits: true });
    const at = DateTime.formatIso(yield* DateTime.now);
    const before = (to: ReadonlyArray<string>, out: ReadonlyArray<object>) =>
      restore({
        version: 1,
        devices: [{ id: "old", sessionId, token: DEVICE, service: "sandbox", since: at }],
        told: [{ key: "chat:item-1", about: "chat:x", at, to, group: "summary", isLoud: true }],
        out,
      });
    yield* TestClock.adjust(MINUTE);
    // Newer word on it takes the place of the one the phone shows.
    const old = alertIdOf("summary");
    const out = { group: "summary", title: "2 questions for you", loudAt: START, isStuck: true };
    yield* before([], [out]);
    let push = yield* start;
    yield* push.sendDue;
    expect(received.at(-1)?.headers["apns-collapse-id"]).toBe(old);
    expect(yield* register(push, [old])).toMatchObject({ dismiss: [] });
    // Two servers have one each, and neither takes the place of the other's.
    yield* before(["old"], []);
    push = yield* start;
    yield* push.sendDue;
    const { environmentId, alertId } = received.at(-1)!.payload.body;
    expect(alertId).toBe(alertIdOf(`${environmentId}:summary`));
    expect(received.at(-1)?.headers["apns-collapse-id"]).toBe(alertId);
    push = yield* start;
    expect(yield* register(push, [old, alertId])).toMatchObject({ dismiss: [old] });
    yield* change(id, { type: "settle" });
    yield* push.sendDue;
    expect(received.at(-1)?.payload.dismiss).toEqual([alertId]);

    yield* change(id, { type: "unsettle" });
    yield* before([], [out]);
    push = yield* start;
    yield* change(id, { type: "settle" });
    yield* push.sendDue;
    expect(received.at(-1)?.payload.dismiss).toEqual([old]);
  }).pipe(Effect.scoped),
);
