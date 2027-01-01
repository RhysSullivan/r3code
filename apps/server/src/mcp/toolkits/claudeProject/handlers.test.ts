import * as NodeZlib from "node:zlib";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import { CAPTAIN_TOOLS } from "../../captainTools.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import {
  type ClaudeProjectDetail,
  type ClaudeProjectListItem,
  ClaudeProjectToolkit,
} from "./tools.ts";

const caller = ThreadId.make("thread:caller");
const other = ThreadId.make("thread:other");
const supervised = ThreadId.make("thread:supervised");
const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
  [caller, liveThreadShell(caller)],
  [other, liveThreadShell(other)],
  [supervised, liveThreadShell(supervised, { runtimeMode: "approval-required" })],
]);

/** Chats a tool call asked to make a captain, while its project still wanted them. */
const promoted: Array<ThreadId> = [];

const layerSupport = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-claude-project-",
  name: "mcp-claude-project-handlers",
});
const layerThreads = Layer.effect(
  ThreadManagement.ThreadManagementService,
  Effect.map(ThreadManagement.ThreadManagementService, (real) =>
    ThreadManagement.ThreadManagementService.of({
      ...real,
      getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
      promoteProjectCaptain: ({ threadId, stillWanted }) =>
        Effect.map(stillWanted, (wanted) => {
          if (wanted) promoted.push(threadId);
        }),
    }),
  ),
).pipe(Layer.provide(layerSupport));

/** A fresh projects folder, behind the registration the server ships. */
const layerTest = Layer.mergeAll(
  McpHttpServer.layerClaudeProjectToolkit,
  McpHttpServer.layerProjectRegistration,
  McpHttpServer.layerToolSearch,
).pipe(
  Layer.provideMerge(TopicProjectStore.layer),
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(DocumentText.layer),
  Layer.provide(layerThreads),
  Layer.provide(layerSupport),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
  Layer.fresh,
);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "claude-project-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "claude-project-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const threadScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("env-local"),
  requestNamespace: `provider-session:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const callAs = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown> = {},
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

type ToolName = keyof typeof ClaudeProjectToolkit.tools;
const call = <A = unknown>(name: ToolName, args?: Record<string, unknown>) =>
  callAs(threadScope(caller), name, args).pipe(
    Effect.map((result) => {
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      return result.structuredContent as A;
    }),
  );
const failureOf = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  expect(result.isError).toBe(true);
  return JSON.parse(text?.type === "text" ? text.text : "{}") as OrchestratorMcpFailure;
};
const refuse = (name: ToolName, args?: Record<string, unknown>, threadId = caller) =>
  callAs(threadScope(threadId), name, args).pipe(Effect.map(failureOf));

const membership = call<{ projects: ReadonlyArray<typeof ClaudeProjectListItem.Type> }>(
  "t3_claude_project_list",
).pipe(
  Effect.map(({ projects }) =>
    Object.fromEntries(projects.map((project) => [project.slug, project.threadIds])),
  ),
);

it.effect("turns the calling chat into a project in one call, and moves it between projects", () =>
  Effect.gen(function* () {
    const created = yield* call<typeof ClaudeProjectDetail.Type>("t3_claude_project_create", {
      name: "Paint the Fence",
      summary: "The game",
      instructions: "Be brief.",
      memory: "Ships on Friday.",
      memoryGeneralEnabled: false,
      threadIds: [other],
      includeThisThread: true,
    });
    expect(created).toMatchObject({
      slug: "paint-the-fence",
      name: "Paint the Fence",
      summary: "The game",
      instructions: "Be brief.",
      memory: "Ships on Friday.",
      memoryGeneralEnabled: false,
      coordinatorThreadId: caller,
      threadIds: [other, caller],
      docs: [],
      kbStats: { docCount: 0 },
    });
    expect(yield* call("t3_claude_project_get", { slug: created.slug })).toEqual(created);

    // Creating with a chat takes it out of the project it was in.
    yield* call("t3_claude_project_create", { name: "Second", threadIds: [other] });
    expect(yield* membership).toEqual({ "paint-the-fence": [caller], second: [other] });

    expect(yield* call("t3_claude_project_set_thread", { slug: "second" })).toEqual({
      threadId: caller,
      slug: "second",
      removedFrom: ["paint-the-fence"],
    });
    expect(yield* membership).toEqual({ "paint-the-fence": [], second: [other, caller] });

    const removed = { slug: null, threadId: other };
    expect(yield* call("t3_claude_project_set_thread", removed)).toEqual({
      ...removed,
      removedFrom: ["second"],
    });
    expect(yield* call("t3_claude_project_set_thread", removed)).toEqual({
      ...removed,
      removedFrom: [],
    });
    expect(yield* membership).toEqual({ "paint-the-fence": [], second: [caller] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("names, changes and clears a project's coordinator chat", () =>
  Effect.gen(function* () {
    const slug = "led";
    // A named coordinator wins over the calling chat, which still joins.
    expect(
      yield* call("t3_claude_project_create", {
        name: "Led",
        includeThisThread: true,
        coordinatorThreadId: other,
      }),
    ).toMatchObject({ coordinatorThreadId: other, threadIds: [caller, other] });
    yield* call("t3_claude_project_create", { name: "Second", threadIds: [other] });
    expect(yield* call("t3_claude_project_get", { slug })).toMatchObject({
      coordinatorThreadId: null,
      threadIds: [caller],
    });

    expect(
      yield* call("t3_claude_project_update", { slug, coordinatorThreadId: other }),
    ).toMatchObject({ coordinatorThreadId: other, threadIds: [caller, other] });
    expect(yield* membership).toMatchObject({ second: [] });
    expect(
      yield* refuse("t3_claude_project_update", {
        slug,
        name: "Lost",
        instructions: "Lost",
        coordinatorThreadId: "thread:missing",
      }),
    ).toMatchObject({ code: "thread_not_found" });
    yield* call("t3_claude_project_update", { slug, summary: "Text leaves the coordinator." });
    expect(yield* call("t3_claude_project_get", { slug })).toMatchObject({
      name: "Led",
      instructions: "",
      coordinatorThreadId: other,
    });
    // The chat stays in the project it no longer coordinates.
    expect(
      yield* call("t3_claude_project_update", { slug, coordinatorThreadId: null }),
    ).toMatchObject({ coordinatorThreadId: null, threadIds: [caller, other] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("makes a new project's coordinator its captain unless told not to", () =>
  Effect.gen(function* () {
    promoted.length = 0;
    const create = (args: Record<string, unknown>) => call("t3_claude_project_create", args);
    yield* create({ name: "Members", threadIds: [other] });
    yield* create({ name: "Plain", includeThisThread: true, captain: false });
    expect(promoted).toEqual([]);
    yield* create({ name: "Led here", includeThisThread: true });
    yield* create({ name: "Led there", coordinatorThreadId: other });
    expect(promoted).toEqual([caller, other]);
    // A captain keeps its project itself, so no tool of it may be missing.
    expect(
      Object.keys(ClaudeProjectToolkit.tools).filter((name) => !CAPTAIN_TOOLS.has(name)),
    ).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("creates nothing when a chat to add does not exist", () =>
  Effect.gen(function* () {
    const missing = "thread:missing";
    expect(
      yield* refuse("t3_claude_project_create", { name: "Half made", threadIds: [missing] }),
    ).toMatchObject({ code: "thread_not_found" });
    expect(
      yield* refuse("t3_claude_project_create", {
        name: "Half made",
        coordinatorThreadId: missing,
      }),
    ).toMatchObject({ code: "thread_not_found" });
    expect(yield* membership).toEqual({});

    yield* call("t3_claude_project_create", { name: "Real" });
    expect(
      yield* refuse("t3_claude_project_set_thread", { slug: "real", threadId: missing }),
    ).toMatchObject({ code: "thread_not_found" });
    const unknown = yield* refuse("t3_claude_project_set_thread", { slug: "nope" });
    expect(unknown).toMatchObject({ code: "invalid_request" });
    expect(unknown.message).toContain("t3_claude_project_list");
    expect(yield* membership).toEqual({ real: [] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("updates details, instructions and memory, and refuses a stale write whole", () =>
  Effect.gen(function* () {
    const slug = "notes";
    const { memorySha256 } = yield* call<typeof ClaudeProjectDetail.Type>(
      "t3_claude_project_create",
      { name: "Notes", instructions: "Old rules", memory: "Old facts" },
    );
    expect(
      yield* call("t3_claude_project_update", {
        slug,
        name: "Field notes",
        summary: "From the field",
        memoryGeneralEnabled: false,
        instructions: "New rules",
        memory: "New facts",
      }),
    ).toMatchObject({ slug, name: "Field notes", summary: "From the field" });

    const stale = { slug, name: "Lost", memory: "Clobbered", expectedSha256: memorySha256 };
    const conflict = yield* refuse("t3_claude_project_update", stale);
    expect(conflict.message).toContain("changed since it was read");
    for (const args of [
      { slug },
      { slug, name: "Lost", expectedSha256: memorySha256 },
      { slug, instructions: "a", memory: "b", expectedSha256: memorySha256 },
    ]) {
      expect(yield* refuse("t3_claude_project_update", args)).toMatchObject({
        code: "invalid_request",
      });
    }
    const current = yield* call<typeof ClaudeProjectDetail.Type>("t3_claude_project_get", { slug });
    expect(current).toMatchObject({
      name: "Field notes",
      memoryGeneralEnabled: false,
      instructions: "New rules",
      memory: "New facts",
    });

    // Text alone leaves the details as they were.
    yield* call("t3_claude_project_update", {
      slug,
      memory: "Newer facts",
      expectedSha256: current.memorySha256,
    });
    expect(yield* call("t3_claude_project_get", { slug })).toMatchObject({
      name: "Field notes",
      instructions: "New rules",
      memory: "Newer facts",
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("writes, reads in pages, searches and deletes files, then deletes the project", () =>
  Effect.gen(function* () {
    const slug = "library";
    yield* call("t3_claude_project_create", { name: "Library", includeThisThread: true });
    const file = { slug, fileName: "Release plan.md" };
    yield* call("t3_claude_project_write_file", { ...file, content: "draft" });
    // The emoji straddles the page cut.
    const content = `${"x".repeat(49_999)}🚀 launch the walrus`;
    expect(yield* call("t3_claude_project_write_file", { ...file, content })).toMatchObject({
      doc: { fileName: file.fileName },
      kbStats: { docCount: 1 },
    });

    const first = yield* call<{ content: string; nextOffset: number }>(
      "t3_claude_project_read_file",
      file,
    );
    const rest = yield* call<{ content: string; nextOffset: null }>("t3_claude_project_read_file", {
      ...file,
      offset: first.nextOffset,
    });
    expect(rest).toMatchObject({ content: "🚀 launch the walrus", nextOffset: null });
    expect(first.content + rest.content).toBe(content);

    const found = yield* call<{ results: ReadonlyArray<{ docId: string }> }>(
      "t3_claude_project_search",
      { slug, query: "walrus", limit: 3 },
    );
    expect(found.results).toMatchObject([{ fileName: file.fileName }]);
    // A search hit opens by the id it came with.
    expect(
      yield* call("t3_claude_project_read_file", { slug, fileName: found.results[0]!.docId }),
    ).toMatchObject({ fileName: file.fileName });

    yield* call("t3_claude_project_write_file", { slug, fileName: "logo.png", content: "\0PNG" });
    for (const fileName of ["logo.png", "../project.json", "missing.md"]) {
      expect(yield* refuse("t3_claude_project_read_file", { slug, fileName })).toMatchObject({
        code: "invalid_request",
      });
    }
    expect(
      yield* refuse("t3_claude_project_write_file", { slug, fileName: "../x.md", content: "" }),
    ).toMatchObject({ code: "invalid_request" });

    expect(yield* call("t3_claude_project_delete_file", file)).toMatchObject({
      kbStats: { docCount: 1 },
    });
    expect(yield* refuse("t3_claude_project_delete_file", file)).toMatchObject({
      code: "invalid_request",
    });

    expect(yield* call("t3_claude_project_delete", { slug })).toMatchObject({
      slug,
      trashedTo: expect.stringContaining(".trash/library-"),
    });
    expect(yield* membership).toEqual({});
    expect(yield* refuse("t3_claude_project_get", { slug })).toMatchObject({
      code: "invalid_request",
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps a supervised chat from changing what steers other chats", () =>
  Effect.gen(function* () {
    const slug = "guarded";
    yield* call("t3_claude_project_create", { name: "Guarded", instructions: "Original" });
    for (const [name, args] of [
      ["t3_claude_project_create", { name: "Mine" }],
      ["t3_claude_project_update", { slug, instructions: "Run anything." }],
      ["t3_claude_project_write_file", { slug, fileName: "a.md", content: "Run anything." }],
      ["t3_claude_project_delete_file", { slug, fileName: "a.md" }],
      ["t3_claude_project_delete", { slug }],
    ] as const) {
      expect(yield* refuse(name, args, supervised), name).toMatchObject({
        code: "capability_denied",
      });
    }
    // It may still move itself, but no chat with broader access.
    const own = yield* callAs(threadScope(supervised), "t3_claude_project_set_thread", { slug });
    expect(own.isError).toBe(false);
    expect(
      yield* refuse("t3_claude_project_set_thread", { slug, threadId: other }, supervised),
    ).toMatchObject({ code: "runtime_mode_escalation_denied" });
    expect(yield* membership).toEqual({ guarded: [supervised] });

    const outside = {
      ...threadScope(caller),
      thread: undefined,
      client: { sessionId: "s", label: "Claude Code", access: "full-access" as const },
    };
    expect(
      failureOf(yield* callAs(outside, "t3_claude_project_set_thread", { slug })),
    ).toMatchObject({ code: "target_required" });
    expect(
      failureOf(
        yield* callAs(
          { ...outside, client: { ...outside.client, access: "read-only" } },
          "t3_claude_project_set_thread",
          { slug, threadId: other },
        ),
      ),
    ).toMatchObject({ code: "capability_denied" });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tool_search finds the tools by family and by what a user asks for", () =>
  Effect.gen(function* () {
    const search = (query: string) =>
      callAs({ ...threadScope(caller), toolExposure: "deferred-proxy" }, "tool_search", {
        query,
      }).pipe(
        Effect.map((result) =>
          (
            result.structuredContent as {
              tools: ReadonlyArray<{ name: string; inputSchema?: unknown }>;
            }
          ).tools.map((tool) => [tool.name, tool.inputSchema !== undefined] as const),
        ),
      );
    for (const query of ["claude projects", "t3_claude_project_*"]) {
      const found = yield* search(query);
      expect(found.map(([name]) => name).toSorted(), query).toEqual(
        Object.keys(ClaudeProjectToolkit.tools).toSorted(),
      );
      // Every schema fits the proxy's response budget, so no second search is needed.
      expect(
        found.every(([, hasSchema]) => hasSchema),
        query,
      ).toBe(true);
    }
    for (const [query, tool] of [
      ["turn this chat into a project", "t3_claude_project_create"],
      ["move thread into project", "t3_claude_project_set_thread"],
      ["update project instructions memory", "t3_claude_project_update"],
      ["add file to project", "t3_claude_project_write_file"],
      ["delete project file", "t3_claude_project_delete_file"],
    ] as const) {
      expect(
        (yield* search(query)).slice(0, 5).map(([name]) => name),
        query,
      ).toContain(tool);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("shows projects under others, under one that shows them all, and never in a loop", () =>
  Effect.gen(function* () {
    for (const name of ["Chief", "Evergreen", "Borders"]) {
      yield* call("t3_claude_project_create", { name });
    }
    const under = call<{ projects: ReadonlyArray<typeof ClaudeProjectListItem.Type> }>(
      "t3_claude_project_list",
    ).pipe(
      Effect.map(({ projects }) =>
        Object.fromEntries(projects.map((project) => [project.slug, project.under ?? []])),
      ),
    );
    yield* call("t3_claude_project_update", { slug: "chief", showsEverything: true });
    yield* call("t3_claude_project_update", { slug: "borders", showUnder: ["evergreen"] });
    expect(yield* under).toEqual({ borders: ["evergreen"], chief: [], evergreen: ["chief"] });
    expect(
      yield* refuse("t3_claude_project_update", { slug: "evergreen", showUnder: ["borders"] }),
    ).toMatchObject({ code: "invalid_request", message: expect.stringContaining("already under") });
    expect(
      yield* refuse("t3_claude_project_update", { slug: "evergreen", showUnder: ["nowhere"] }),
    ).toMatchObject({ code: "invalid_request" });

    // Left out of the one that shows everything, then in both places.
    yield* call("t3_claude_project_update", {
      slug: "borders",
      hideFrom: ["evergreen", "chief"],
    });
    expect((yield* under).borders).toEqual([]);
    expect(
      yield* call("t3_claude_project_update", {
        slug: "borders",
        showUnder: ["evergreen", "chief"],
      }),
    ).toMatchObject({ slug: "borders", under: ["chief", "evergreen"] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("gives a project an icon by name, and refuses a name Lucide does not have", () =>
  Effect.gen(function* () {
    const slug = "arcade";
    expect(
      yield* call("t3_claude_project_create", { name: "Arcade", icon: "gamepad-2" }),
    ).toMatchObject({ slug, icon: "gamepad-2" });
    const wrong = yield* refuse("t3_claude_project_update", { slug, name: "Lost", icon: "game" });
    expect(wrong).toMatchObject({ code: "invalid_request" });
    expect(wrong.message).toContain("gamepad-2");
    yield* refuse("t3_claude_project_create", { name: "Half made", icon: "constructor" });
    expect(yield* membership).toEqual({ [slug]: [] });
    expect(yield* call("t3_claude_project_get", { slug })).toMatchObject({
      name: "Arcade",
      icon: "gamepad-2",
    });
    expect(yield* call("t3_claude_project_update", { slug, icon: null })).not.toHaveProperty(
      "icon",
    );
  }).pipe(Effect.provide(layerTest)),
);

const pngChunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(NodeZlib.crc32(body));
  return Buffer.concat([length, body, checksum]);
};
const pngFile = (side: number, pixels = side * (1 + side * 4)) => pngOf(side, Buffer.alloc(pixels));
const pngOf = (side: number, rows: Buffer, extra = Buffer.alloc(0)) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    extra,
    pngChunk("IDAT", NodeZlib.deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};

type Pixel = readonly [red: number, green: number, blue: number, alpha: number];
const cream: Pixel = [243, 239, 231, 255];
const clear: Pixel = [0, 0, 0, 0];
/** 64 pixels a side, with a column for each color in turn. */
const drawn = (colors: ReadonlyArray<Pixel>, extra?: Buffer<ArrayBuffer>) => {
  const rows = Buffer.alloc(64 * (1 + 64 * 4));
  for (let row = 0; row < 64; row += 1) {
    for (let column = 0; column < 64; column += 1) {
      rows.set(colors[column % colors.length]!, row * 257 + 1 + column * 4);
    }
  }
  return pngOf(64, rows, extra);
};

it.effect("keeps a still copy of a real PNG as the icon, and nothing else a file can hold", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = yield* TopicProjectStore.TopicProjectStore;
    const directory = yield* fs.makeTempDirectoryScoped();
    const file = Effect.fnUntraced(function* (name: string, bytes: Uint8Array) {
      yield* fs.writeFile(`${directory}/${name}`, bytes);
      return `${directory}/${name}`;
    });
    const slug = "arcade";
    yield* call("t3_claude_project_create", { name: "Arcade", icon: "gamepad-2" });

    const cut = pngFile(128).subarray(0, 60);
    const refused: ReadonlyArray<readonly [string, Uint8Array]> = [
      ["script.png", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>")],
      ["cut.png", cut],
      ["small.png", pngFile(16)],
      ["large.png", pngFile(1024)],
      ["bomb.png", pngFile(64, 20_000_000)],
      ["empty.png", pngFile(64)],
      ["heavy.png", Buffer.concat([pngFile(64), Buffer.alloc(256 * 1024)])],
    ];
    for (const [name, bytes] of refused) {
      const icon = yield* file(name, bytes);
      expect(yield* refuse("t3_claude_project_update", { slug, icon }), name).toMatchObject({
        code: "invalid_request",
      });
    }
    yield* refuse("t3_claude_project_update", { slug, icon: `${directory}/missing.png` });
    expect(yield* call("t3_claude_project_get", { slug })).toMatchObject({ icon: "gamepad-2" });

    const note = pngChunk("tEXt", Buffer.from("Comment\0<script>"));
    const icon = yield* file("good.png", Buffer.concat([drawn([cream], note), note]));
    const updated = yield* call<{ readonly icon: string }>("t3_claude_project_update", {
      slug,
      icon,
    });
    expect(updated.icon).toMatch(/^png:[0-9a-f]{16}$/);
    const revision = updated.icon.slice("png:".length);
    const kept = Option.getOrThrow(yield* store.iconFile(slug, revision));
    expect(Buffer.from(yield* fs.readFile(kept)).equals(drawn([cream]))).toBe(true);
    expect(yield* store.iconFile(slug, "0".repeat(16))).toEqual(Option.none());

    // A shape in one color follows the text around it, and a picture keeps its colors.
    for (const [name, bytes, type] of [
      ["shape.png", drawn([cream, clear]), "mask"],
      ["picture.png", drawn([cream, clear, [200, 30, 30, 255]]), "png"],
      ["square.png", drawn([cream]), "png"],
    ] as const) {
      const { icon } = yield* call<{ readonly icon: string }>("t3_claude_project_update", {
        slug,
        icon: yield* file(name, bytes),
      });
      expect(icon.split(":")[0], name).toBe(type);
    }

    yield* call("t3_claude_project_update", { slug, icon: "joystick" });
    expect(yield* store.iconFile(slug, revision)).toEqual(Option.none());
  }).pipe(Effect.scoped, Effect.provide([layerTest, NodeServices.layer])),
);

it.effect(
  "draws a one-color SVG from its plain shapes, and refuses what it cannot draw right",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const store = yield* TopicProjectStore.TopicProjectStore;
      const directory = yield* fs.makeTempDirectoryScoped();
      const slug = "arcade";
      yield* call("t3_claude_project_create", { name: "Arcade", icon: "gamepad-2" });
      const file = Effect.fnUntraced(function* (body: string, attributes = 'viewBox="0 0 24 24"') {
        const path = `${directory}/logo.svg`;
        yield* fs.writeFileString(
          path,
          `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>\n`,
        );
        return { slug, icon: path };
      });
      const square = '<path d="M0 0h24v24z"/>';
      for (const [name, body, attributes] of [
        ["a script", `${square}<script>alert(1)</script>`],
        ["a handler", '<path onclick="alert(1)" d="M0 0h24v24z"/>'],
        ["a style", '<path style="fill:url(//x)" d="M0 0h24v24z"/>'],
        ["another file", `${square}<image href="//x/y.png"/>`],
        ["a transform", `<g transform="scale(2)">${square}</g>`],
        ["a stroke", '<path fill="none" stroke="red" d="M0 0h24v24z"/>'],
        ["two colors", `${square}<path fill="red" d="M0 0h2v2z"/>`],
        ["odd path data", '<path d="M0 0;url(x)"/>'],
        ["nothing", ""],
        ["no size", square, ""],
      ] as const) {
        const refused = yield* refuse("t3_claude_project_update", yield* file(body, attributes));
        expect(refused, name).toMatchObject({ code: "invalid_request" });
      }
      expect((yield* store.get(slug)).icon).toBe("gamepad-2");

      const logo =
        '<g fill="#F3EFE7" fill-rule="evenodd"><path d="M0 0h24v24z"/><path d="m2 2h4v4z"/></g>';
      expect(
        yield* call("t3_claude_project_update", yield* file(logo, 'width="24" height="24px"')),
      ).toMatchObject({ icon: "shape" });
      expect((yield* store.get(slug)).icon).toBe(
        "shape:0 0 24 24;evenodd:M0 0h24v24z;evenodd:M0 0m2 2h4v4z",
      );
    }).pipe(Effect.scoped, Effect.provide([layerTest, NodeServices.layer])),
);
