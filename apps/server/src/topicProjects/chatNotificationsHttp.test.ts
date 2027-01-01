import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts/workflow";
import {
  AuthSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { NotificationCard, NotificationWait } from "@t3tools/contracts/chatNotification";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Etag from "effect/http/Etag";
import * as TestClock from "effect/testing/TestClock";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerHttp from "../http.ts";
import * as CaptainReplyReactor from "../orchestration-v2/CaptainReplyReactor.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as DirectPush from "../push/DirectPush.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as ChatNotificationsHttp from "./chatNotificationsHttp.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import { syncChats } from "./NotificationReactor.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { announce, settledWaits } from "./workDone.ts";

class NotificationsTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.notifications,
) {}

const decodeThread = Schema.decodeSync(OrchestrationV2AppThread);
const decodeTurnItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);
const decodeMessage = Schema.decodeUnknownSync(OrchestrationV2ConversationMessage);
const decodeRun = Schema.decodeUnknownSync(OrchestrationV2Run);
const now = DateTime.makeUnsafe("2026-12-26T00:00:00.000Z");
const chat = (id: string, parentThreadId: string | null = null) =>
  decodeThread({
    id,
    projectId: "workspace",
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: parentThreadId ?? id,
      parentThreadId,
      relationshipToParent: parentThreadId === null ? null : "subagent",
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  });

const serve = Effect.gen(function* () {
  /** Which of the open questions the small model finds answered, and what it was asked. */
  const judge = {
    asked: new Array<string>(),
    answered: new Array<number>(),
    /** Happens while it thinks. */
    meanwhile: Effect.void as Effect.Effect<unknown>,
  };
  let scopes: ReadonlyArray<AuthEnvironmentScope> = ["orchestration:read", "orchestration:operate"];
  /** What the workflows of this server ask or wait with. */
  const workflows = {
    questions: new Array<WorkflowQuestion>(),
    runs: new Array<WorkflowRun>(),
  };
  const services = yield* Layer.build(
    CaptainReplyReactor.layer.pipe(
      Layer.provideMerge(ChatNotificationStore.layer),
      Layer.provideMerge(TopicProjectStore.layer),
      Layer.provide(
        Layer.succeed(TextGenerators.TextGenerators, {
          runner: () =>
            Effect.succeed((request) => {
              judge.asked.push(request.prompt);
              return Effect.andThen(
                judge.meanwhile,
                TextGenerationOperations.decodeJsonReply(
                  request,
                  "test",
                  JSON.stringify({ answered: judge.answered }),
                ),
              );
            }),
          listModels: () => Effect.die("Unexpected model search"),
        }),
      ),
      Layer.provideMerge(
        McpToolkitSupport.makeMcpTestBaseLayer({ prefix: "t3-chat-notifications-http-" }),
      ),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    ),
  );
  const routes = HttpApiBuilder.layer(NotificationsTestApi).pipe(
    Layer.provide(ChatNotificationsHttp.layer),
    Layer.provide(
      Layer.succeed(DirectPush.DirectPush, {
        register: () => Effect.succeed({ registered: true, dismiss: [] }),
        forget: () => Effect.void,
        userIsThere: () => Effect.void,
        offers: () => Stream.empty,
        take: () => Effect.succeed(false),
        returns: Stream.empty,
        sendDue: Effect.succeed(0),
      }),
    ),
    Layer.provide(Layer.succeedContext(services)),
    Layer.provide(
      Layer.succeed(Workflows.Workflows, {
        ...Workflows.disabled,
        questions: Effect.sync(() => workflows.questions),
        list: ({ status } = {}) =>
          Effect.sync(() => workflows.runs.filter((run) => run.status === status)),
      }),
    ),
    Layer.provide(
      Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
        Effect.suspend(() =>
          effect.pipe(
            Effect.provideService(EnvironmentAuthenticatedPrincipal, {
              sessionId: AuthSessionId.make("test-session"),
              subject: "test",
              method: "bearer-access-token",
              scopes: new Set(scopes),
            }),
          ),
        ),
      ),
    ),
    Layer.provide(ServerHttp.layerApiBodyLimit),
    Layer.provide(HttpPlatform.layer),
    Layer.provide(Etag.layerWeak),
    Layer.provide(NodeServices.layer),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
  yield* Effect.addFinalizer(() => Effect.promise(dispose));
  const request = (method: string, query: string, body?: unknown) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://localhost/api/notifications${query}`, {
          method,
          ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        }),
      );
      const text = await response.text();
      return { status: response.status, body: text === "" ? null : JSON.parse(text) };
    });
  const eventSink = Context.get(services, EventSink.EventSinkV2);
  const reactor = Context.get(services, CaptainReplyReactor.CaptainReplyReactor);
  let ordinal = 0;
  const turns = new Map<string, { readonly ordinal: number; readonly createdAt: DateTime.Utc }>();
  return {
    request,
    list: (list: "active" | "settled") =>
      Effect.map(request("GET", `?list=${list}`), ({ body }) => ({
        cards: body.cards.map((card: { readonly threadId: string }) => card.threadId),
        sent: body.entries.map((entry: { readonly threadId: string }) => entry.threadId),
        settledCount: body.settledCount,
      })),
    change: (fields: object) => request("POST", "", { sent: [], cards: [], ...fields }),
    store: Context.get(services, ChatNotificationStore.ChatNotificationStore),
    projects: Context.get(services, TopicProjectStore.TopicProjectStore),
    orchestrator: Context.get(services, Orchestrator.OrchestratorV2),
    judge,
    workflows,
    /** What waits, by the chat or run it is in. */
    waits: (list: "active" | "settled" = "active") =>
      Effect.map(request("GET", `?list=${list}`), ({ body }) =>
        body.waits.map(({ kind, threadId, run, title, text }: NotificationWait) => ({
          kind,
          in: run?.id ?? threadId,
          says: title ?? text,
        })),
      ),
    setScopes: (next: ReadonlyArray<AuthEnvironmentScope>) => {
      scopes = next;
    },
    start: (...threads: ReadonlyArray<ReturnType<typeof chat>>) =>
      eventSink.write({
        events: threads.map((thread) => ({
          id: EventId.make(`create-${thread.id}`),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        })),
      }),
    /** A card that waits for the user, with what the chat shows of it. */
    card: (
      threadId: string,
      kind: "command" | "user_input",
      status: "pending" | "resolved" = "pending",
      createdAt = now,
    ) =>
      eventSink.write({
        events: [
          {
            id: EventId.make(`request-${threadId}-${status}`),
            type: "runtime-request.updated",
            threadId: ThreadId.make(threadId),
            nodeId: NodeId.make("node"),
            occurredAt: now,
            payload: {
              id: RuntimeRequestId.make(`request:${threadId}`),
              nodeId: NodeId.make("node"),
              providerTurnId: null,
              nativeRequestRef: null,
              kind,
              status,
              responseCapability: { type: "message" },
              createdAt,
              resolvedAt: status === "resolved" ? now : null,
            },
          },
        ],
      }),
    /** A message of the user, and what becomes of its turn. */
    turn: Effect.fnUntraced(function* (
      threadId: string,
      id: string,
      text: string,
      {
        status = "queued",
        inTurn = id,
        isStarted = false,
        checks = true,
      }: {
        readonly status?: string;
        readonly inTurn?: string;
        readonly isStarted?: boolean;
        /** Whether to wait for what the small model says. */
        readonly checks?: boolean;
      } = {},
    ) {
      const at = DateTime.add(now, { seconds: (ordinal += 1) });
      const known = turns.get(id) ?? { ordinal: turns.size + 1, createdAt: at };
      const base = { threadId: ThreadId.make(threadId), occurredAt: now };
      const stored = yield* eventSink.write({
        events: [
          {
            ...base,
            id: EventId.make(`message-${id}-${ordinal}`),
            type: "message.updated",
            payload: decodeMessage({
              id,
              threadId,
              runId: `run-${inTurn}`,
              nodeId: null,
              role: "user",
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              streaming: false,
              createdAt: known.createdAt,
              updatedAt: at,
            }),
          },
          {
            ...base,
            id: EventId.make(`run-${id}-${ordinal}`),
            type: turns.has(id) ? "run.updated" : "run.created",
            payload: decodeRun({
              id: `run-${id}`,
              threadId,
              ordinal: known.ordinal,
              providerInstanceId: "codex",
              modelSelection: { instanceId: "codex", model: "gpt-5.4" },
              providerThreadId: null,
              userMessageId: id,
              rootNodeId: null,
              activeAttemptId: null,
              status,
              requestedAt: known.createdAt,
              startedAt: isStarted ? at : null,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            }),
          },
        ],
      });
      turns.set(id, known);
      for (const { event } of stored) {
        yield* reactor.followWorkDone(event);
        if (checks) yield* reactor.checkAnswer(event);
      }
    }),
    item: Effect.fnUntraced(function* (threadId: string, id: string, fields: object) {
      const at = DateTime.add(now, { seconds: (ordinal += 1) });
      const [stored] = yield* eventSink.write({
        events: [
          {
            id: EventId.make(`item-${id}-${ordinal}`),
            type: "turn-item.updated",
            threadId: ThreadId.make(threadId),
            occurredAt: now,
            payload: decodeTurnItem({
              id,
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: null,
              startedAt: at,
              completedAt: at,
              updatedAt: at,
              ...fields,
            }),
          },
        ],
      });
      yield* reactor.followWorkDone(stored!.event);
      yield* reactor.checkAnswer(stored!.event);
    }),
  };
});

const wrote = (id: string, text: string) => ({
  type: "user_message",
  messageId: id,
  inputIntent: "steer",
  createdBy: "user",
  creationSource: "web",
  attachments: [],
  text,
});

it.effect("never answers a card, whatever the user does with its row", () =>
  Effect.gen(function* () {
    const { start, card, item, list, change, orchestrator, request } = yield* serve;
    yield* start(chat("deploy"));
    yield* card("deploy", "command");
    yield* item("deploy", "ask", {
      type: "approval_request",
      requestId: "request:deploy",
      requestKind: "command",
      prompt: "Run `rm -rf build`?",
      status: "pending",
      completedAt: null,
    });
    const isPending = Effect.map(
      orchestrator.getThreadProjection(ThreadId.make("deploy")),
      ({ runtimeRequests }) =>
        runtimeRequests.map(({ status, decision, answers }) => ({ status, decision, answers })),
    );
    const untouched = [{ status: "pending", decision: undefined, answers: undefined }];
    expect((yield* request("GET", "?list=active")).body.cards).toMatchObject([
      { kind: "approval", text: "Run rm -rf build?", itemId: "ask", threadId: "deploy" },
    ]);
    const cards = ["request:deploy"];
    for (const fields of [
      { type: "settle" },
      { type: "restore" },
      { type: "settle" },
      { type: "unsettle" },
      { type: "snooze", until: "2030-01-01T00:00:00.000Z" },
      { type: "wake" },
      { type: "settle" },
    ]) {
      expect((yield* change({ ...fields, cards })).status).toBeLessThan(300);
      expect(yield* isPending).toEqual(untouched);
    }
    expect(yield* list("active")).toMatchObject({ cards: [] });
    expect(yield* list("settled")).toMatchObject({ cards: ["deploy"], settledCount: 1 });
    // Nor does what they write in the chat, even if it reads like a yes.
    yield* item("deploy", "yes", wrote("yes", "yes, approved"));
    expect(yield* isPending).toEqual(untouched);
    // Answered where it is asked, the row goes by itself.
    yield* card("deploy", "command", "resolved");
    expect(yield* list("settled")).toMatchObject({ cards: [], settledCount: 0 });
  }).pipe(Effect.scoped),
);

it.effect("lists every card that only the user can answer, also in a worker of a captain", () =>
  Effect.gen(function* () {
    const { start, card, item, list, change, request, setScopes } = yield* serve;
    yield* start(
      chat("main"),
      ...["worker", "asker", "link"].map((id) => chat(id, "main")),
      chat("own-link"),
    );
    yield* card("worker", "command");
    // The page itself goes by the real time.
    const justNow = yield* TestClock.withLive(DateTime.now);
    yield* card("asker", "user_input", "pending", justNow);
    // One that its captain left lying since is for the user.
    yield* start(chat("lying", "main"));
    yield* card("lying", "user_input");
    yield* card("main", "user_input");
    for (const threadId of ["link", "own-link"]) {
      yield* item(threadId, `card-${threadId}`, {
        type: "link_request",
        nodeId: "node",
        reason: "Sign in to your other machine",
        linkStatus: "pending",
        status: "waiting",
        completedAt: null,
      });
    }
    // The question of the worker is for its captain, which has just been asked.
    expect((yield* list("active")).cards.toSorted()).toEqual([
      "link",
      "lying",
      "main",
      "own-link",
      "worker",
    ]);
    const { cards } = (yield* request("GET", "?list=active")).body;
    const kinds = new Map(
      cards.map(({ threadId, kind }: NotificationCard) => [threadId, kind] as const),
    );
    expect(Object.fromEntries(kinds)).toEqual({
      main: "question",
      lying: "question",
      worker: "approval",
      link: "sign-in",
      "own-link": "sign-in",
    });
    expect(cards).toContainEqual(
      expect.objectContaining({
        threadId: "link",
        text: "Sign in to your other machine",
        itemId: "card-link",
      }),
    );
    setScopes(["orchestration:read"]);
    expect((yield* change({ type: "settle", cards: ["request:main"] })).status).toBe(403);
    // Nor may it have the titles sent to a phone of its own.
    const phone = { token: "ab".repeat(32), service: "sandbox", bundleId: "app", shown: [] };
    expect((yield* request("PUT", "/device", phone)).status).toBe(403);
    // Or keep the owner's phone quiet, for which it takes more than writing in chats.
    setScopes(["orchestration:read", "orchestration:operate"]);
    expect((yield* request("POST", "/presence", { on: "computer" })).status).toBe(403);
  }).pipe(Effect.scoped),
);

it.effect("lists the questions of workflows and the runs that wait to be started again", () =>
  Effect.gen(function* () {
    const { workflows, waits, change, list, request } = yield* serve;
    const at = "2026-12-26T00:00:00.000Z";
    const run = (runId: string, fields: Partial<WorkflowRun>): WorkflowRun => ({
      runId,
      workflow: "publish",
      version: 1,
      title: `Publish ${runId}`,
      status: "paused",
      detail: "The upload failed three times",
      result: null,
      pauses: 1,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: at,
      updatedAt: at,
      endedAt: null,
      ...fields,
    });
    workflows.questions.push({
      runId: "asks",
      name: "approve",
      request: { title: "Publish the video today?", choices: ["yes", "no"] },
      askedAt: at,
      thread: null,
    });
    workflows.runs.push(
      run("stuck", {}),
      run("rests", { resumesAt: "2026-12-27T00:00:00.000Z" }),
      run("over", { endedAt: at }),
      run("runs", { status: "running" }),
    );
    const asked = { kind: "workflow", in: "asks", says: "Publish the video today?" };
    const paused = { kind: "workflow", in: "stuck", says: "The upload failed three times" };
    expect(yield* waits()).toEqual([asked, paused]);
    // The row is named after its run, because it has no chat.
    expect((yield* request("GET", "?list=active")).body.chats).toContainEqual({
      threadId: "workflow:stuck",
      title: "Publish stuck",
    });

    // The user can put it off, and answering it takes it away.
    const [first] = (yield* request("GET", "?list=active")).body.waits;
    yield* change({ type: "settle", cards: [first.requestId] });
    expect(yield* waits()).toEqual([paused]);
    expect(yield* waits("settled")).toEqual([asked]);
    expect(yield* list("settled")).toMatchObject({ settledCount: 1 });
    workflows.questions.length = 0;
    expect(yield* list("settled")).toMatchObject({ settledCount: 0 });
  }).pipe(Effect.scoped),
);

it.effect("an agent waits until the user answers it in its chat, with or without a quote", () =>
  Effect.gen(function* () {
    const { start, item, list, change, store, projects, orchestrator, request, judge } =
      yield* serve;
    // One of them works for a project's captain, and has the same way to the user and back.
    yield* start(chat("captain"), chat("tax", "captain"), chat("other"));
    const { slug } = yield* projects.create({ name: "Money" });
    yield* projects.update(slug, { coordinatorThreadId: ThreadId.make("captain") });
    yield* Effect.forkScoped(
      syncChats(orchestrator, {
        states: Effect.map(store.sent, (state) => [state]),
        changes: store.changes,
      }),
    );
    /** What the chat itself says, which the lists and the phone's alert go by. */
    const waitsIn = (threadId: string) =>
      orchestrator
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.map((shell) => shell?.userNotification?.waits === true));
    const soon = (threadId: string, waits: boolean) =>
      waitsIn(threadId).pipe(
        Effect.repeat({ until: (now) => now === waits, schedule: Schedule.spaced(20) }),
        Effect.timeout("5 seconds"),
        TestClock.withLive,
      );
    const send = Effect.fnUntraced(function* (threadId: string, text: string) {
      const id = yield* store.changeSent((state) => {
        const sent = announce(
          state,
          {
            threadId: ThreadId.make(threadId),
            text,
            title: `Title of ${threadId}`,
            isInProgress: false,
            waits: true,
          },
          "2026-12-26T00:00:00.000Z",
        )!;
        return [sent.state, sent.id];
      });
      yield* item(threadId, `sent-${id}`, {
        type: "dynamic_tool",
        toolName: "send_to_user",
        input: {},
        output: { sentMessage: text, workDoneId: id, message: "Shown" },
      });
      return id;
    });
    yield* send("tax", "Please sign the form.");
    yield* send("other", "Please turn on the printer.");
    expect((yield* list("active")).sent.toSorted()).toEqual(["other", "tax"]);
    expect((yield* request("GET", "?list=active")).body.entries).toContainEqual(
      expect.objectContaining({ threadId: "tax", title: "Title of tax", waits: true }),
    );
    expect((yield* request("GET", "?list=active")).body.chats).toEqual(
      expect.arrayContaining([
        { threadId: "tax", title: "Money" },
        { threadId: "other", title: "other" },
      ]),
    );
    yield* soon("tax", true);
    yield* soon("other", true);

    // What is about something else, or may be, leaves it open.
    yield* item("tax", "aside", wrote("aside", "How is the printer doing?"));
    expect((yield* list("active")).sent.toSorted()).toEqual(["other", "tax"]);
    expect(yield* waitsIn("tax")).toBe(true);
    judge.answered = [1];
    yield* item("tax", "reply", wrote("reply", "signed it"));
    expect(yield* list("active")).toMatchObject({ sent: ["other"] });
    yield* soon("tax", false);
    // Its alert keeps its words, and does not come again now that the user is done with it.
    expect(
      (yield* orchestrator.getThreadShell(ThreadId.make("tax")))?.userNotification,
    ).toMatchObject({
      title: "Title of tax",
      settled: true,
    });
    expect(yield* waitsIn("other")).toBe(true);
    // The reply woke it already, so settling is no news to it.
    expect(settledWaits(yield* store.sent)).toEqual([]);

    // Right under the only question, a yes needs no model.
    expect(judge.asked).toHaveLength(2);
    yield* send("tax", "May I file it?");
    yield* item("tax", "yes", wrote("yes", "Yes, go ahead."));
    expect(yield* list("active")).toMatchObject({ sent: ["other"] });
    expect(judge.asked).toHaveLength(2);

    // A reply to an older message of the same entry is about that one, until a model says more.
    yield* send("tax", "Which train do you take?");
    const trip = (yield* store.sent).entries.at(-1)!.id;
    yield* store.changeSent((state) => {
      const news = { id: trip, title: "Which hotel do you want?", text: "", waits: true };
      const threadId = ThreadId.make("tax");
      return [
        announce(state, { ...news, threadId, isInProgress: false }, "2026-12-26T00:00:30.000Z")!
          .state,
        undefined,
      ];
    });
    yield* item("tax", "hotel", {
      type: "dynamic_tool",
      toolName: "send_to_user",
      input: {},
      output: { sentMessage: "Which hotel do you want?", workDoneId: trip, message: "Shown" },
    });
    const quotes = (messageId: string, text: string) =>
      `${serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("local"),
        threadId: ThreadId.make("tax"),
        messageId: MessageId.make(messageId),
        text: "Which",
        start: 0,
        end: 5,
        prefix: "",
        suffix: "",
      })} ${text}`;
    judge.answered = [];
    yield* item("tax", "train", wrote("train", quotes(`sent-${trip}`, "Yes")));
    expect((yield* list("active")).sent.toSorted()).toEqual(["other", "tax"]);
    expect(judge.asked).toHaveLength(3);
    expect(judge.asked.at(-1)).toContain('a reply to this older one: "Which train do you take?"');
    judge.answered = [1];
    yield* item("tax", "both", wrote("both", quotes(`sent-${trip}`, "The early one, and the inn")));
    expect(yield* list("active")).toMatchObject({ sent: ["other"] });

    yield* change({ type: "settle", sent: ["w2"] });
    expect(settledWaits(yield* store.sent)).toMatchObject([
      { id: "w2", threadId: "other", named: `your notification "Title of other"` },
    ]);
    expect(yield* list("settled")).toMatchObject({ settledCount: 4 });
  }).pipe(Effect.scoped),
);

it.effect("a reply settles what it answers at once, unless its agent never gets it", () =>
  Effect.gen(function* () {
    const { start, item, turn, change, request, store, judge } = yield* serve;
    yield* start(chat("fence"));
    const threadId = ThreadId.make("fence");
    let sent = 0;
    const send = Effect.fnUntraced(function* (title: string, known?: string) {
      const at = `2026-12-26T00:00:00.${String((sent += 1)).padStart(3, "0")}Z`;
      const id = yield* store.changeSent((state) => {
        const news = { id: known, threadId, text: title, title, isInProgress: false, waits: true };
        const next = announce(state, news, at)!;
        return [next.state, next.id];
      });
      yield* item("fence", `sent-${title}`, {
        type: "dynamic_tool",
        toolName: "send_to_user",
        input: {},
        output: { sentMessage: title, workDoneId: id, message: "Shown" },
      });
      return id;
    });
    const to = (title: string, text = "Yes") =>
      `${serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("local"),
        threadId,
        messageId: MessageId.make(`sent-${title}`),
        text: title,
        start: 0,
        end: title.length,
        prefix: "",
        suffix: "",
      })} ${text}`;
    const open = Effect.map(request("GET", "?list=active"), ({ body }) =>
      body.entries
        .filter((entry: { readonly waits?: true }) => entry.waits)
        .map((entry: { readonly title: string }) => entry.title)
        .toSorted(),
    );
    /** All that is open, also what no agent waits for any more. */
    const titles = Effect.map(request("GET", "?list=active"), ({ body }) =>
      body.entries.map((entry: { readonly title: string }) => entry.title),
    );
    const [paint, gate] = ["Paint it red?", "Order the gate?"];
    const paintId = yield* send(paint);
    const gateId = yield* send(gate);
    expect(yield* open).toEqual([gate, paint]);

    // The agent is busy, so the message waits. The user is done with it all the same.
    yield* turn("fence", "reply", to(paint));
    expect(yield* open).toEqual([gate]);
    expect(settledWaits(yield* store.sent)).toEqual([]);
    // They make it about the other one, and then take it back.
    yield* turn("fence", "reply", to(gate));
    expect(yield* open).toEqual([paint]);
    yield* turn("fence", "reply", to(gate), { status: "cancelled" });
    expect(yield* open).toEqual([gate, paint]);

    // One whose turn never began, or was stopped by then.
    for (const status of ["failed", "interrupted"]) {
      const id = `direct-${status}`;
      yield* turn("fence", id, to(paint), { status: "starting" });
      yield* item("fence", `turn-item:message:${id}`, {
        ...wrote(id, to(paint)),
        inputIntent: "turn_start",
        runId: `run-${id}`,
      });
      expect(yield* open).toEqual([gate]);
      yield* turn("fence", id, to(paint), { status });
      expect(yield* open).toEqual([gate, paint]);
    }
    // One for an agent at work, that it did not look at before it was stopped.
    const steer = { ...wrote("unread", to(paint)), status: "pending", completedAt: null };
    yield* item("fence", "turn-item:message:unread", steer);
    expect(yield* open).toEqual([gate]);
    yield* item("fence", "turn-item:message:unread", { ...steer, status: "cancelled" });
    expect(yield* open).toEqual([gate, paint]);

    // Two answers to the same question: it stays answered while one of them is there.
    const red = to(paint, "Yes, red");
    yield* turn("fence", "one", to(paint));
    yield* turn("fence", "two", red);
    yield* turn("fence", "one", to(paint), { status: "cancelled" });
    expect(yield* open).toEqual([gate]);
    yield* turn("fence", "two", red, { status: "cancelled" });
    expect(yield* open).toEqual([gate, paint]);

    // Moved into the turn that goes on, it is still their answer.
    yield* turn("fence", "steered", to(paint));
    yield* turn("fence", "steered", to(paint), { status: "cancelled", inTurn: "other" });
    expect(yield* open).toEqual([gate]);

    // That a turn began proves nothing: its provider can still turn it down. What the agent does
    // in it proves that it has the message.
    const door = "Paint the door too?";
    yield* send(door, paintId);
    for (const [id, gets] of [
      ["refused", false],
      ["begun", true],
    ] as const) {
      yield* turn("fence", id, to(door));
      yield* turn("fence", id, to(door), { status: "running", isStarted: true });
      yield* item("fence", `out-${id}`, {
        runId: `run-${id}`,
        providerTurnId: "provider-turn",
        ...(gets
          ? { type: "assistant_message", messageId: `out-${id}`, text: "On it.", streaming: false }
          : {
              type: "error",
              failure: { class: "unknown", message: "Not now", code: null, retryable: null },
            }),
      });
      yield* turn("fence", id, to(door), { status: "failed", isStarted: true });
      expect(yield* open).toEqual(gets ? [gate] : [gate, door]);
    }

    // Without a quote a model says what it answers, unless the user took it back by then.
    judge.answered = [1];
    yield* turn("fence", "plain", "And the gate too, thanks");
    expect(yield* open).toEqual([]);
    yield* turn("fence", "plain", "And the gate too, thanks", { status: "cancelled" });
    expect(yield* open).toEqual([gate]);
    judge.meanwhile = Effect.orDie(
      turn("fence", "hasty", "The gate too", { status: "cancelled", checks: false }),
    );
    yield* turn("fence", "hasty", "The gate too");
    expect(yield* open).toEqual([gate]);
    judge.meanwhile = Effect.void;

    // It moves to another turn, before the model has said what it answers and after.
    const plainly = "And the gate, please";
    const steered = (id: string) =>
      item("fence", `turn-item:message:${id}`, {
        ...wrote(id, plainly),
        status: "pending",
        completedAt: null,
        runId: "run-steered",
      });
    judge.meanwhile = Effect.orDie(turn("fence", "soon", plainly, { checks: false }));
    yield* steered("soon");
    judge.meanwhile = Effect.void;
    expect(yield* open).toEqual([]);
    yield* turn("fence", "soon", plainly, { status: "cancelled" });
    expect(yield* open).toEqual([gate]);
    yield* steered("later");
    yield* turn("fence", "later", plainly);
    expect(yield* open).toEqual([]);
    yield* turn("fence", "later", plainly, { status: "cancelled" });
    expect(yield* open).toEqual([gate]);

    // What they said before they opened it again does not keep it closed.
    const says = { type: "assistant_message", text: "Fine.", streaming: false };
    yield* turn("fence", "first", to(gate));
    yield* item("fence", "out-first", {
      ...says,
      messageId: "out-first",
      runId: "run-first",
      providerTurnId: "provider-turn",
    });
    yield* change({ type: "unsettle", sent: [gateId] });
    expect(yield* titles).toContain(gate);
    yield* turn("fence", "second", to(gate, "No, wait"));
    expect(yield* titles).not.toContain(gate);
    yield* turn("fence", "second", to(gate, "No, wait"), { status: "cancelled" });
    expect(yield* titles).toContain(gate);

    // Changed after a newer question, it can answer that one.
    judge.answered = [];
    yield* turn("fence", "late", "How is the weather?");
    const oak = "Oak or steel?";
    yield* send(oak, gateId);
    judge.answered = [1];
    yield* turn("fence", "late", "Oak, please");
    expect(yield* open).toEqual([]);
    yield* turn("fence", "late", "Oak, please", { status: "cancelled" });
    expect(yield* open).toEqual([oak]);

    // What the agent asks meanwhile stays, whatever becomes of the older reply.
    yield* turn("fence", "early", to(oak, "Oak"));
    const hinges = "Which hinges?";
    yield* send(hinges, gateId);
    yield* item("fence", "turn-item:message:early", {
      ...wrote("early", to(oak, "Oak")),
      inputIntent: "queued_turn",
      runId: "run-early",
    });
    expect(yield* open).toEqual([hinges]);
  }).pipe(Effect.scoped),
);
