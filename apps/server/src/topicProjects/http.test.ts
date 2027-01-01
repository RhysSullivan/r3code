import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import {
  OrchestrationV2AppThread,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerHttp from "../http.ts";
import { workerSelection } from "../mcp/workerReasoning.ts";
import * as CaptainReplyReactor from "../orchestration-v2/CaptainReplyReactor.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { hasUnansweredUserMessage } from "../orchestration-v2/captain.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { BUNDLED_CLAUDE_MODEL_CATALOG } from "../provider/ClaudeModelCatalog.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as TopicProjectHttp from "./http.ts";
import { applyCaptainChange } from "./responsibilities.ts";
import * as TopicProjectCoordinator from "./TopicProjectCoordinator.ts";
import { fillEmptyLists } from "./topicProjectOverview.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { announce } from "./workDone.ts";

class TopicProjectTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.topicProjects,
) {}

const decodeThread = Schema.decodeSync(OrchestrationV2AppThread);
const decodeTurnItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);
const now = DateTime.makeUnsafe("2026-12-26T00:00:00.000Z");
const appThread = (id: string, title: string, parentThreadId: string | null = null) =>
  decodeThread({
    id,
    projectId: "workspace",
    title,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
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

const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const projectModel = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-6",
  options: [{ id: "effort", value: "low" }],
};
const workModel = { ...projectModel, instanceId: ProviderInstanceId.make("work") };
const driverOf = (instanceId: ProviderInstanceId) =>
  ProviderDriverKind.make(instanceId === codexModel.instanceId ? "codex" : "claudeAgent");
const listedProvider = (
  { instanceId, model }: { readonly instanceId: ProviderInstanceId; readonly model: string },
  auth: ServerProvider["auth"]["status"] = "authenticated",
): ServerProvider => ({
  instanceId,
  driver: driverOf(instanceId),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: auth },
  checkedAt: "2026-12-26T00:00:00.000Z",
  models: [
    // The shipped catalog's options, so a default they do not offer is dropped here too.
    BUNDLED_CLAUDE_MODEL_CATALOG.models.find((entry) => entry.model.slug === model)?.model ?? {
      slug: model,
      name: model,
      isCustom: false,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
});

const serveWith = Effect.fnUntraced(function* (
  options: Pick<
    NonNullable<Parameters<typeof McpToolkitSupport.makeMcpTestBaseLayer>[0]>,
    "providerRegistry" | "settings"
  >,
) {
  let scopes: ReadonlyArray<AuthEnvironmentScope> = ["orchestration:read", "orchestration:operate"];
  const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
  const services = yield* Layer.build(
    Layer.merge(TopicProjectCoordinator.layer, CaptainReplyReactor.layer).pipe(
      Layer.provideMerge(TopicProjectStore.layer),
      Layer.provideMerge(ChatNotificationStore.layer),
      Layer.provideMerge(
        McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-topic-projects-http-",
          adapterRegistry: ProviderAdapterRegistry.layerFromAdapters(
            [codexModel, projectModel, workModel].map(({ instanceId, model }) =>
              McpToolkitSupport.makeScriptedProviderAdapter({
                instanceId,
                driver: driverOf(instanceId),
                model,
                cwd: process.cwd(),
                capabilities: CodexProviderCapabilities,
                turns,
              }),
            ),
          ),
          ...options,
        }),
      ),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    ),
  );
  const routes = HttpApiBuilder.layer(TopicProjectTestApi).pipe(
    Layer.provide(TopicProjectHttp.layer),
    Layer.provide(Layer.succeedContext(services)),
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
  const request = (method: string, path: string, body?: unknown) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://localhost/api/topic-projects${path}`, {
          method,
          ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        }),
      );
      const text = await response.text();
      return { status: response.status, body: text === "" ? null : JSON.parse(text) };
    });
  return {
    request,
    turns,
    store: Context.get(services, TopicProjectStore.TopicProjectStore),
    worker: Context.get(services, EffectWorker.OrchestrationEffectWorkerV2),
    reactor: Context.get(services, CaptainReplyReactor.CaptainReplyReactor),
    eventSink: Context.get(services, EventSink.EventSinkV2),
    orchestrator: Context.get(services, Orchestrator.OrchestratorV2),
    projects: Context.get(services, ProjectService.ProjectService),
    threads: Context.get(services, ThreadManagementService.ThreadManagementService),
    writeReport: Effect.fnUntraced(function* (slug: string, fileName: string, contents: string) {
      const fs = Context.get(services, FileSystem.FileSystem);
      const records = yield* Context.get(services, TopicProjectStore.TopicProjectStore).records;
      const folder = `${records.find((record) => record.slug === slug)!.directory}/reports`;
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(`${folder}/${fileName}`, contents);
    }),
    makeWorkspace: (name: string) => {
      const fs = Context.get(services, FileSystem.FileSystem);
      return fs.makeTempDirectoryScoped({ prefix: "t3-topic-projects-workspace-" }).pipe(
        Effect.map((parent) => `${parent}/${name}`),
        Effect.tap((folder) => fs.makeDirectory(folder)),
      );
    },
    setScopes: (next: ReadonlyArray<AuthEnvironmentScope>) => {
      scopes = next;
    },
  };
});
const serve = serveWith({});

it.effect("serves a project's whole life over HTTP", () =>
  Effect.gen(function* () {
    const { request, eventSink, writeReport } = yield* serve;
    yield* eventSink.write({
      events: [
        appThread("titled", "Evergreen sign-in"),
        appThread("assigned", "Something else"),
        appThread("child", "Evergreen sign-in worker", "titled"),
      ].map((thread) => ({
        id: EventId.make(`create-${thread.id}`),
        type: "thread.created" as const,
        threadId: thread.id,
        occurredAt: now,
        payload: thread,
      })),
    });

    expect(yield* request("GET", "")).toEqual({
      status: 200,
      body: { order: {}, nesting: { links: {}, everything: {} }, projects: [] },
    });
    const created = yield* request("POST", "", { name: "Evergreen", instructions: "Rules" });
    expect(created).toMatchObject({
      status: 200,
      body: { slug: "evergreen", instructions: "Rules" },
    });
    expect(yield* request("POST", "", { name: "Evergreen" })).toMatchObject({ status: 409 });
    expect(yield* request("POST", "", { name: "x", slug: "../up" })).toMatchObject({ status: 400 });

    expect(
      yield* request("PATCH", "/evergreen", { summary: "The product.", icon: "🚀" }),
    ).toMatchObject({ status: 200, body: { summary: "The product.", icon: "🚀" } });

    const instructions = { content: "New rules", expectedSha256: created.body.instructionsSha256 };
    const saved = yield* request("PUT", "/evergreen/instructions", instructions);
    expect(saved).toMatchObject({ status: 200, body: { path: "PROJECT.md" } });
    expect(yield* request("PUT", "/evergreen/instructions", instructions)).toMatchObject({
      status: 409,
      body: { _tag: "TopicProjectConflictError", currentSha256: saved.body.sha256 },
    });
    expect(
      yield* request("PUT", "/evergreen/memory", { path: "topics/auth.md", content: "Passkeys" }),
    ).toMatchObject({ status: 200 });

    // Larger than the 1 MB other routes accept, and quoted characters double on the wire.
    const content = `${'"'.repeat(1_500_000)} passkey rollout`;
    expect(
      yield* request("POST", "/evergreen/docs", { fileName: "plan v1.md", content }),
    ).toMatchObject({ status: 200, body: { kbStats: { useSearch: true, docCount: 1 } } });
    expect(
      yield* request("GET", `/evergreen/docs/doc/${encodeURIComponent("plan v1.md")}`),
    ).toMatchObject({ status: 200, body: { content } });
    expect(
      yield* request("GET", `/evergreen/docs/doc/${encodeURIComponent("../project.json")}`),
    ).toMatchObject({ status: 400 });
    expect(
      yield* request("POST", "/evergreen/docs", {
        fileName: "big.md",
        content: "x".repeat(8_000_000),
      }),
    ).toMatchObject({ status: 413, body: { limit: "project_tokens" } });

    const hits = yield* request("POST", "/evergreen/search", { query: "passkeys", limit: 15 });
    expect(hits.body.map((hit: { docId: string }) => hit.docId).toSorted()).toEqual([
      "knowledge/plan v1.md",
      "topics/auth.md",
    ]);
    expect(yield* request("POST", "/evergreen/search", { query: "a", limit: 16 })).toMatchObject({
      status: 400,
    });

    const threads = (body: { threadId: string; action: string }) =>
      request("POST", "/evergreen/threads", body);
    expect(yield* threads({ threadId: "assigned", action: "assign" })).toMatchObject({
      status: 200,
      body: { threadIds: ["assigned"] },
    });
    expect((yield* request("GET", "")).body.projects).toMatchObject([
      {
        threadIds: ["assigned"],
        suggestedThreadIds: [],
        effectiveThreadIds: ["assigned"],
      },
    ]);
    yield* threads({ threadId: "assigned", action: "unassign" });
    expect((yield* request("GET", "")).body.projects).toMatchObject([
      { threadIds: [], suggestedThreadIds: [], effectiveThreadIds: [] },
    ]);

    const place = { key: "n", at: 2 };
    expect(yield* request("PUT", "/order", { evergreen: place })).toEqual({
      status: 200,
      body: { evergreen: place },
    });
    // A project only another machine has is placed here too, and a late older move changes nothing.
    expect(
      yield* request("PUT", "/order", { evergreen: { key: "z", at: 1 }, elsewhere: place }),
    ).toMatchObject({ status: 200 });
    expect((yield* request("GET", "")).body.order).toEqual({ evergreen: place, elsewhere: place });
    expect((yield* request("PUT", "/order", { "../up": place })).body).not.toHaveProperty("../up");
    expect(yield* request("PUT", "/order", { evergreen: { key: "a", at: 3 } })).toMatchObject({
      status: 400,
    });

    const nesting = {
      links: { evergreen: { chief: { key: "n", at: 2 } } },
      everything: { chief: { on: true, at: 2 } },
    };
    expect(yield* request("PUT", "/nesting", nesting)).toEqual({ status: 200, body: nesting });
    expect((yield* request("GET", "")).body.nesting).toEqual(nesting);

    const doc = `/evergreen/docs/${encodeURIComponent("plan v1.md")}`;
    expect(yield* request("DELETE", doc)).toMatchObject({
      status: 200,
      body: { kbStats: { knowledgeTokens: 0 } },
    });
    expect(yield* request("DELETE", doc)).toMatchObject({ status: 404 });
    // A report saved by the older project tools is one more file here, so the same route deletes it.
    yield* writeReport("evergreen", "audit.md", "Findings");
    expect((yield* request("GET", "/evergreen")).body.reports).toMatchObject([
      { fileName: "audit.md" },
    ]);
    expect(yield* request("DELETE", "/evergreen/docs/audit.md")).toMatchObject({ status: 200 });
    expect((yield* request("GET", "/evergreen")).body.reports).toEqual([]);
    expect(yield* request("DELETE", "/evergreen")).toMatchObject({ status: 200 });
    expect(yield* request("GET", "/evergreen")).toMatchObject({
      status: 404,
      body: { _tag: "TopicProjectNotFoundError" },
    });
  }).pipe(Effect.scoped),
);

it.effect("creates a project with a captain that writes to the user first", () =>
  Effect.gen(function* () {
    const { request, orchestrator, projects, makeWorkspace, turns, worker } = yield* serve;
    const modelSelection = { instanceId: "codex", model: "gpt-5.4" };
    const start = (body: Record<string, unknown> = {}) =>
      request("POST", "", { startCoordinator: true, modelSelection, ...body });

    // A chat that cannot be made leaves no project behind.
    expect(yield* start()).toMatchObject({ status: 400, body: { code: "invalid_request" } });
    for (const folder of ["other", "agent-workspace"]) {
      yield* projects.create({
        commandId: CommandId.make(`create-${folder}`),
        projectId: ProjectId.make(folder),
        title: folder,
        workspaceRoot: yield* makeWorkspace(folder),
      });
    }
    expect(yield* start({ modelSelection: undefined })).toMatchObject({ status: 400 });
    expect(yield* start({ workspaceProjectId: "gone" })).toMatchObject({ status: 400 });
    // The launch refuses this one once the project exists, so the project has to go again.
    expect(
      yield* start({ name: "Refused", modelSelection: { instanceId: "none", model: "x" } }),
    ).toMatchObject({ status: 500 });
    expect((yield* request("GET", "")).body.projects).toEqual([]);

    const created = yield* start({ name: " " });
    expect(created).toMatchObject({ status: 200, body: { name: "New Project" } });
    const { slug, coordinatorThreadId } = created.body;
    const threadId = ThreadId.make(coordinatorThreadId);
    expect((yield* request("GET", `/${slug}`)).body).toEqual(created.body);
    const chat = yield* orchestrator.getThreadProjection(threadId);
    expect(chat.thread).toMatchObject({
      title: "New Project",
      projectId: "agent-workspace",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
    });
    // Labs' Captain mode is off here.
    expect(chat.thread.captain).toBeTruthy();
    expect(chat.runs).toHaveLength(1);
    expect(chat.messages).toMatchObject([
      { createdBy: "agent", creationSource: "server", text: expect.stringContaining(slug) },
    ]);
    // Nothing reads as the user's own message, neither on screen nor as one still to be answered.
    expect(chat.turnItems.map((item) => item.type)).toEqual(["notification"]);
    expect(hasUnansweredUserMessage(chat.turnItems, chat.thread.captain!)).toBe(false);

    // The project already knows its chat when the first turn starts.
    // The route runs on the real clock, so its effects are due only by that one.
    yield* TestClock.withLive(worker.drain());
    expect(turns.map(({ turn }) => turn.message.text)).toEqual([
      expect.stringMatching(
        new RegExp(`slug="${slug}"[\\s\\S]*captain of this project[\\s\\S]*natural welcome`, "u"),
      ),
    ]);

    // Any number of projects can wait for a name, and one the user titled is not placeholder text.
    const second = yield* start({ workspaceProjectId: "other" });
    expect(second.status).toBe(200);
    expect(second.body.slug).not.toBe(slug);
    const secondThreadId = ThreadId.make(second.body.coordinatorThreadId);
    expect((yield* orchestrator.getThreadShell(secondThreadId))?.projectId).toBe("other");
    expect(yield* start({ name: "Evergreen" })).toMatchObject({
      status: 200,
      body: { slug: "evergreen" },
    });

    // The chat follows its project's name until someone titles the chat itself.
    const title = Effect.map(orchestrator.getThreadShell(threadId), (shell) => shell?.title);
    yield* request("PATCH", `/${slug}`, { name: "Groceries" });
    expect(yield* title).toBe("Groceries");
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("rename-chat"),
      threadId,
      title: "Weekly shop",
    });
    yield* request("PATCH", `/${slug}`, { name: "Food" });
    expect(yield* title).toBe("Weekly shop");
  }).pipe(Effect.scoped),
);

it.effect("lists what the captain missed, and tells it what the user changes in the list", () =>
  Effect.gen(function* () {
    const { request, orchestrator, projects, makeWorkspace, reactor, turns, worker, eventSink } =
      yield* serve;
    yield* projects.create({
      commandId: CommandId.make("create-workspace"),
      projectId: ProjectId.make("workspace"),
      title: "workspace",
      workspaceRoot: yield* makeWorkspace("workspace"),
    });
    const created = yield* request("POST", "", {
      startCoordinator: true,
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      name: "Website",
      requestId: "website",
    });
    const threadId = ThreadId.make(created.body.coordinatorThreadId);
    const drain = TestClock.withLive(worker.drain());
    yield* drain;
    const messages = Effect.map(
      orchestrator.getThreadProjection(threadId),
      (projection) => projection.messages,
    );
    /** Ends the captain's turn without a call to the list. The end is reported twice, as it can be. */
    const endTurn = Effect.fnUntraced(function* () {
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs.findLast(
        ({ status }) => status === "starting" || status === "running",
      )!;
      const event = {
        id: EventId.make(`end:${run.id}`),
        type: "run.updated" as const,
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status: "completed" as const, completedAt: now },
      };
      yield* eventSink.write({ events: [event] });
      yield* reactor.handle(event);
      yield* reactor.handle(event);
      yield* drain;
    });
    const open = Effect.map(
      request("GET", ""),
      ({ body }) => body.projects[0].responsibilities.open,
    );

    // Its own greeting is nothing the user asked for.
    yield* endTurn();
    yield* TestClock.withLive(
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("ask"),
        threadId,
        messageId: MessageId.make("ask"),
        text: "Fix the login\nIt fails on Safari.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      }),
    );
    yield* drain;
    const ref = /`(m[0-9a-f]{8})`/u.exec(turns.at(-1)!.turn.message.text)?.[1];
    expect(ref).toBeDefined();

    yield* endTurn();
    const reminders = (yield* messages).filter(({ text }) => text.includes("your turn ended"));
    expect(reminders).toMatchObject([
      { createdBy: "agent", text: expect.stringContaining(`- ${ref}: "Fix the login`) },
    ]);
    expect(yield* open).toEqual([]);

    // The captain ignored its one reminder, so the user sees it and nothing asks again.
    yield* endTurn();
    expect(yield* messages).toHaveLength(3);
    expect(yield* open).toMatchObject([
      { id: "r1", title: "Fix the login", status: "not_picked_up" },
    ]);
    expect((yield* request("GET", "/website/responsibilities")).body).toMatchObject({
      responsibilities: [{ sources: [{ text: "Fix the login\nIt fails on Safari." }] }],
    });

    const change = (body: unknown) => request("POST", "/website/responsibilities", body);
    expect(yield* change({ type: "rename", id: "r9", title: "x" })).toMatchObject({
      status: 404,
      body: { _tag: "TopicProjectResponsibilityNotFoundError" },
    });
    expect(yield* change({ type: "rename", id: "r1", title: "Login on Safari" })).toMatchObject({
      status: 200,
      body: { responsibilities: [{ title: "Login on Safari" }] },
    });
    expect(yield* messages).toHaveLength(3);
    // Something new to do starts the captain, which hears of the earlier change then too.
    yield* change({ type: "add", title: "Dark mode" });
    yield* drain;
    expect(yield* messages).toHaveLength(4);
    expect(turns.at(-1)?.turn.message.text).toMatch(
      /They renamed r1 [^\n]*"Login on Safari"\.\n- They added r2 "Dark mode"\./u,
    );
    yield* endTurn();
    yield* change({ type: "add", title: "Footer" });
    yield* drain;
    expect(turns.at(-1)?.turn.message.text).toContain('They added r3 "Footer"');
    expect(turns.at(-1)?.turn.message.text).not.toContain("They added r2");
  }).pipe(Effect.scoped),
);

it.effect(
  "keeps finished work as the chat's own messages, with the user's reply and its answer",
  () =>
    Effect.gen(function* () {
      const { request, projects, makeWorkspace, reactor, worker, store, eventSink, orchestrator } =
        yield* serve;
      yield* projects.create({
        commandId: CommandId.make("create-workspace"),
        projectId: ProjectId.make("workspace"),
        title: "workspace",
        workspaceRoot: yield* makeWorkspace("workspace"),
      });
      const created = yield* request("POST", "", {
        startCoordinator: true,
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        name: "Website",
        requestId: "website",
      });
      const threadId = ThreadId.make(created.body.coordinatorThreadId);
      yield* TestClock.withLive(worker.drain());
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      let ordinal = 1_000;
      /** Puts a message in the chat and tells the reactor, as the event stream would. */
      const write = Effect.fnUntraced(function* (id: string, fields: object) {
        ordinal += 1;
        const at = DateTime.add(now, { seconds: ordinal });
        const event = {
          id: EventId.make(`event:${id}`),
          type: "turn-item.updated" as const,
          threadId,
          occurredAt: at,
          payload: decodeTurnItem({
            id,
            threadId,
            runId: run.id,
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
        };
        // The sink gives an item its place in the chat.
        const [stored] = yield* eventSink.write({ events: [event] });
        yield* reactor.followWorkDone(stored!.event);
      });
      const say = (id: string, sentMessage: string, workDoneId?: string) =>
        write(id, {
          type: "dynamic_tool",
          toolName: "message_user",
          input: {},
          output: { sentMessage, workDoneId },
        });
      const wrote = (id: string, text: string, quoted?: string) =>
        write(id, {
          type: "user_message",
          messageId: id,
          inputIntent: "steer",
          createdBy: "user",
          creationSource: "web",
          attachments: [],
          text:
            quoted === undefined
              ? text
              : `${serializeAssistantCitation({
                  version: 1,
                  environmentId: EnvironmentId.make("local"),
                  threadId,
                  messageId: MessageId.make(quoted),
                  text: "The button",
                  start: 0,
                  end: 10,
                  prefix: "",
                  suffix: "",
                })} ${text}`,
        });
      const announced = yield* store.changeWorkDone("website", (state) => {
        const next = announce(
          state,
          { threadId, text: "The button is easy to find now.", isInProgress: false },
          "2026-12-26T00:00:00.000Z",
        )!;
        return Effect.succeed([next.state, next.id] as const);
      });
      const page = Effect.map(request("GET", "/website/work-done"), ({ body }) => body.entries);
      const said = Effect.map(page, (entries) =>
        entries.map(
          ({ items }: { readonly items: ReadonlyArray<{ readonly item: { id: string } }> }) =>
            items.map(({ item }) => item.id),
        ),
      );
      // Not before its message is in the chat.
      expect(yield* page).toEqual([]);

      yield* say("news", "The button is easy to find now.", announced);
      yield* say("chatter", "Anything else?");
      expect(yield* page).toMatchObject([
        {
          id: "w1",
          items: [{ item: { output: { sentMessage: "The button is easy to find now." } } }],
        },
      ]);
      yield* wrote("reply", "Make it green", "news");
      yield* say("answer", "On it.");
      yield* wrote("aside", "What is the weather?");
      yield* say("other", "Sunny.");
      expect(yield* said).toEqual([["news", "reply", "answer"]]);

      const project = Effect.map(request("GET", ""), ({ body }) => body.projects[0]);
      const listed = Effect.map(project, ({ workDone }) => workDone);
      const inList = (list: string) =>
        Effect.map(request("GET", `/website/work-done?list=${list}`), ({ body }) =>
          body.entries.map(({ id }: { readonly id: string }) => id),
        );
      // The reply settled it, and "On it" did not bring it back.
      expect(yield* inList("active")).toEqual([]);
      expect(yield* inList("settled")).toEqual(["w1"]);
      expect(yield* project).toMatchObject({ activity: { snoozed: [], settledCount: 1 } });
      const change = (fields: object) =>
        request("POST", "/website/activity", { workDone: ["w1"], responsibilities: [], ...fields });
      expect((yield* change({ type: "unsettle" })).status).toBeLessThan(300);
      expect(yield* inList("active")).toEqual(["w1"]);
      expect((yield* change({ type: "snooze", until: "tomorrow" })).status).toBe(400);

      const { latestAt } = yield* listed;
      yield* request("POST", "/website/work-done/seen", { seenAt: latestAt });
      expect(yield* listed).toEqual({ count: 1, latestAt, seenAt: latestAt });
    }).pipe(Effect.scoped),
);

it.effect(
  "tells a captain of the projects under its own, and has those without a list make one",
  () =>
    Effect.gen(function* () {
      const {
        request,
        orchestrator,
        projects,
        makeWorkspace,
        threads,
        turns,
        worker,
        store,
        eventSink,
      } = yield* serve;
      yield* projects.create({
        commandId: CommandId.make("create-workspace"),
        projectId: ProjectId.make("workspace"),
        title: "workspace",
        workspaceRoot: yield* makeWorkspace("workspace"),
      });
      const drain = TestClock.withLive(worker.drain());
      const start = Effect.fnUntraced(function* (name: string, context?: string) {
        const { body } = yield* request("POST", "", {
          startCoordinator: true,
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          name,
          requestId: name,
          ...(context === undefined ? {} : { context }),
        });
        yield* drain;
        return ThreadId.make(body.coordinatorThreadId);
      });
      const chief = yield* start("Chief", "Look after everything");
      const website = yield* start("Website", "Fix the login");
      yield* start("Quiet");
      const finish = Effect.fnUntraced(function* (threadId: ThreadId) {
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs.findLast(
          ({ status }) => status === "starting" || status === "running",
        );
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`end:${run!.id}`),
              type: "run.updated",
              threadId,
              runId: run!.id,
              occurredAt: now,
              payload: { ...run!, status: "completed", completedAt: now },
            },
          ],
        });
      });
      const heard = Effect.fnUntraced(function* (threadId: ThreadId, step: string) {
        yield* finish(threadId);
        yield* TestClock.withLive(
          orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`say:${step}`),
            threadId,
            messageId: MessageId.make(`say:${step}`),
            text: step,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          }),
        );
        yield* drain;
        return turns.at(-1)!.turn.message.text;
      });
      const nest = (nesting: unknown) => request("PUT", "/nesting", nesting);
      const add = (slug: string, title: string, alsoIn?: ReadonlyArray<string>) =>
        store.changeResponsibilities(slug, (state) => {
          const changed = applyCaptainChange(
            state,
            { add: [{ title, status: "in_progress", alsoIn, sources: [], handlers: [] }] },
            "2026-12-26T00:00:00.000Z",
          );
          return Effect.succeed([Result.getOrThrow(changed).state, undefined] as const);
        });

      expect(turns.at(0)!.turn.message.text).not.toContain("project_overview");
      yield* nest({ links: {}, everything: { chief: { on: true, at: 1 } } });
      const asked = Effect.forEach([chief, website], (threadId) =>
        Effect.map(
          orchestrator.getThreadProjection(threadId),
          ({ messages }) => messages.filter(({ text }) => text.includes("is empty")).length,
        ),
      );
      yield* finish(website);
      yield* fillEmptyLists(threads).pipe(
        Effect.provideService(TopicProjectStore.TopicProjectStore, store),
        Effect.repeat({ times: 1 }),
      );
      // Neither the one above, nor a chat the user has not written in, and only once.
      expect(yield* asked).toEqual([0, 1]);

      yield* add("website", "Pick a color");
      const first = yield* heard(chief, "What needs me?");
      expect(first).toMatch(/captain that runs its work[^]*"Quiet"[^]*nothing open/u);
      expect(first).toMatch(/"Website" \(`website`, main chat[^]*1 open/u);
      // Then only what changed, also when nothing under it is left.
      yield* add("website", "Pick a font", ["quiet"]);
      const second = yield* heard(chief, "And now?");
      expect(second).toMatch(/Changed since[^]*2 open/u);
      expect(second).not.toMatch(/"Quiet"|captain that runs its work/u);
      expect(yield* heard(chief, "Still?")).not.toContain("project_overview");
      yield* nest({ links: {}, everything: { chief: { on: false, at: 2 } } });
      expect(yield* heard(chief, "Gone?")).toMatch(/No longer shown here: `\w+`, `\w+`/u);
    }).pipe(Effect.scoped),
);

it.effect.each([
  // The machine's own default for new threads names an account, not the model projects start on.
  { claude: "authenticated", saved: codexModel, asked: undefined, expected: projectModel },
  { claude: "authenticated", saved: workModel, asked: undefined, expected: workModel },
  { claude: "authenticated", saved: codexModel, asked: codexModel, expected: codexModel },
  { claude: "unauthenticated", saved: codexModel, asked: undefined, expected: codexModel },
] as const)(
  "starts a project on $expected.instanceId with Claude $claude, $saved.instanceId saved and $asked.instanceId asked for",
  ({ claude, saved, asked, expected }) =>
    Effect.gen(function* () {
      const providers = [
        listedProvider(codexModel),
        listedProvider(projectModel, claude),
        listedProvider(workModel, claude),
      ];
      const { request, orchestrator, projects, makeWorkspace, store } = yield* serveWith({
        settings: {
          defaultModelSelection: saved,
          providerInstances: { [workModel.instanceId]: { driver: driverOf(workModel.instanceId) } },
        },
        providerRegistry: ProviderRegistryMock.layer(providers),
      });
      yield* projects.create({
        commandId: CommandId.make("create-folder"),
        projectId: ProjectId.make("folder"),
        title: "folder",
        workspaceRoot: yield* makeWorkspace("folder"),
      });
      const created = yield* request("POST", "", {
        startCoordinator: true,
        ...(asked === undefined ? {} : { modelSelection: asked }),
      });
      expect(created.status).toBe(200);
      const { thread } = yield* orchestrator.getThreadProjection(
        ThreadId.make(created.body.coordinatorThreadId),
      );
      expect(thread.modelSelection).toEqual(expected);
      // The captain's low effort is its own: work it starts without naming one runs at high.
      if (expected !== codexModel) {
        expect(yield* workerSelection(store, thread, providers)).toEqual({
          ...expected,
          options: [{ id: "effort", value: "high" }],
        });
      }
    }).pipe(Effect.scoped),
);

it.effect("starts a project the user named on what they want to work on", () =>
  Effect.gen(function* () {
    const { request, orchestrator, projects, makeWorkspace, turns, worker } = yield* serve;
    yield* projects.create({
      commandId: CommandId.make("create-workspace"),
      projectId: ProjectId.make("workspace"),
      title: "workspace",
      workspaceRoot: yield* makeWorkspace("workspace"),
    });
    const modelSelection = { instanceId: "codex", model: "gpt-5.4" };
    const start = (body: Record<string, unknown>) =>
      request("POST", "", { startCoordinator: true, modelSelection, ...body });
    const chatOf = (response: { body: { coordinatorThreadId: string } }) =>
      orchestrator.getThreadProjection(ThreadId.make(response.body.coordinatorThreadId));

    const context = "Redesign onboarding\n\nso more new users finish setup";
    const form = { name: "Onboarding", context, requestId: "first", creationSource: "mobile" };
    // A refused submission leaves nothing, so the same one works once the cause is gone.
    expect(
      yield* start({ ...form, modelSelection: { instanceId: "none", model: "x" } }),
    ).toMatchObject({ status: 500 });
    // Never a project alone, without the chat and message it was asked for.
    expect(yield* start({ ...form, context: "x".repeat(120_001) })).toMatchObject({ status: 400 });
    expect((yield* request("GET", "")).body.projects).toEqual([]);

    // Sent twice at once, and again after its answer got lost.
    const [created, twin] = yield* Effect.all([start(form), start(form)], {
      concurrency: "unbounded",
    });
    const repeated = yield* start(form);
    expect(created).toMatchObject({
      status: 200,
      body: { slug: "onboarding", name: "Onboarding", summary: "", instructions: "", memory: "" },
    });
    for (const again of [twin, repeated]) {
      expect(again.body.coordinatorThreadId).toBe(created.body.coordinatorThreadId);
    }
    expect((yield* request("GET", "")).body.projects).toHaveLength(1);

    const chat = yield* chatOf(created);
    expect(chat.thread).toMatchObject({ title: "Onboarding", modelSelection });
    expect(chat.messages).toMatchObject([
      { text: context, createdBy: "user", creationSource: "mobile" },
    ]);
    expect(chat.turnItems.filter(({ type }) => type !== "command_execution")).toMatchObject([
      { type: "user_message", text: context },
    ]);
    expect(hasUnansweredUserMessage(chat.turnItems, chat.thread.captain!)).toBe(true);
    yield* TestClock.withLive(worker.drain());
    expect(turns.map(({ turn }) => turn.message.text)).toEqual([
      expect.stringMatching(
        /name="Onboarding"[\s\S]*captain of this project[\s\S]*Never rename the project unless the user asks[\s\S]*Redesign onboarding\n\nso more/u,
      ),
    ]);
    expect((yield* chatOf(created)).thread.title).toBe("Onboarding");

    // The user's own name stays, even one that reads like the placeholder.
    for (const name of ["Groceries", "New Project"]) {
      const greeted = yield* start({ name, context: " \n", requestId: name });
      expect(greeted.body).toMatchObject({ name });
      const { messages, thread } = yield* chatOf(greeted);
      expect(thread.title).toBe(name);
      expect(messages).toMatchObject([
        {
          createdBy: "agent",
          text: expect.stringMatching(/welcome[\s\S]*uses the project's name/u),
        },
      ]);
      expect(messages[0]!.text).not.toMatch(/placeholder|t3_thread_list/u);
    }
    expect(yield* start({ name: "Groceries", requestId: "other" })).toMatchObject({ status: 409 });
  }).pipe(Effect.scoped),
);

it.effect("lets read-only sessions look but not steer", () =>
  Effect.gen(function* () {
    const { request, setScopes } = yield* serve;
    yield* request("POST", "", { name: "Evergreen", instructions: "Rules" });
    yield* request("POST", "/evergreen/docs", { fileName: "a.md", content: "text" });
    const reads = [
      ["GET", ""],
      ["GET", "/evergreen"],
      ["GET", "/evergreen/docs/doc/a.md"],
      ["POST", "/evergreen/search", { query: "text" }],
    ] as const;
    const writes = [
      ["POST", "", { name: "Other" }],
      ["POST", "", { startCoordinator: true }],
      ["PATCH", "/evergreen", { name: "Renamed" }],
      ["PUT", "/evergreen/instructions", { content: "Injected" }],
      ["PUT", "/evergreen/memory", { content: "Injected" }],
      ["POST", "/evergreen/docs", { fileName: "b.md", content: "Injected" }],
      ["DELETE", "/evergreen/docs/a.md"],
      ["POST", "/evergreen/threads", { threadId: "t", action: "assign" }],
      ["PUT", "/order", { evergreen: { key: "n", at: 1 } }],
      ["PUT", "/nesting", { links: {}, everything: { evergreen: { on: true, at: 1 } } }],
      ["DELETE", "/evergreen"],
    ] as const;

    setScopes(["orchestration:read"]);
    for (const [method, path, body] of reads) {
      expect((yield* request(method, path, body)).status, `${method} ${path}`).toBe(200);
    }
    for (const [method, path, body] of writes) {
      expect((yield* request(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
    setScopes([]);
    for (const [method, path, body] of reads) {
      expect((yield* request(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
  }).pipe(Effect.scoped),
);
