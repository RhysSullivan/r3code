import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { TopicProject } from "@t3tools/client-runtime/topic-projects";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import type { TopicProjectKbStats, TopicProjectListItem } from "@t3tools/contracts/topicProject";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTopicProjectMenuItems,
  captainForProjectMove,
  markdownPreview,
  noteFileName,
  otherTopicProjectChats,
  projectCaptainOffer,
  resolveTopicProjectCapacity,
  resolveTopicProjectModel,
  resolveTopicProjectWorkspace,
} from "./topicProjects.logic";

const stats = (knowledgeTokens: number): TopicProjectKbStats => ({
  knowledgeTokens,
  searchThreshold: 50_000,
  maxTokens: 2_000_000,
  useSearch: knowledgeTokens > 50_000,
  fileCount: 1,
  docCount: 1,
  reportCount: 0,
});

it.each([
  [0, { percent: 0, tone: "ok", label: 0 }],
  [2_000, { tone: "ok", label: null }],
  [1_400_000, { percent: 70, tone: "warning", label: 70 }],
  [1_800_000, { percent: 90, tone: "full", label: 90 }],
  [3_000_000, { percent: 100, tone: "full", label: 100 }],
])("reads %d tokens of knowledge as capacity", (tokens, expected) => {
  expect(resolveTopicProjectCapacity(stats(tokens))).toMatchObject(expected);
});

describe("model for a project's main chat", () => {
  const now = Date.parse("2026-12-28T12:00:00.000Z");
  const provider = (instanceId: string, slug: string, extra: Partial<ServerProvider> = {}) =>
    ({
      instanceId,
      driver: instanceId === "codex" ? "codex" : "claudeAgent",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [{ slug, name: slug, isCustom: false, capabilities: null }],
      ...extra,
    }) as unknown as ServerProvider;
  const opus = "claude-opus-5-6";
  const claude = ProviderInstanceId.make("claudeAgent");
  const claudeDriver = ProviderDriverKind.make("claudeAgent");
  const work = ProviderInstanceId.make("work");
  const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" };
  const low = [{ id: "effort", value: "low" }];
  const exhausted = {
    usageLimits: {
      checkedAt: "2026-12-28T11:00:00.000Z",
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 100,
          windowDurationMins: 300,
          resetsAt: "2026-12-28T14:00:00.000Z",
        },
      ],
    },
  } as const;
  const resolve = (
    claudeProviders: ReadonlyArray<ServerProvider>,
    settings: Partial<UnifiedSettings> = {},
    at = now,
  ) =>
    resolveTopicProjectModel({
      settings: { ...DEFAULT_UNIFIED_SETTINGS, defaultModelSelection: codex, ...settings },
      providers: [provider("codex", codex.model), ...claudeProviders],
      managedPolicy: undefined,
      workspace: null,
      stickyModel: codex,
      now: at,
    });

  it("is Opus 5.6 on low, ahead of the default for new threads and the last model used", () => {
    expect(resolve([provider(claude, opus)])).toEqual({
      instanceId: claude,
      model: opus,
      options: low,
    });
  });

  it("runs on the account the default for new threads names", () => {
    expect(
      resolve([provider(claude, opus), provider(work, opus)], {
        defaultModelSelection: { instanceId: work, model: opus },
        providerInstances: { [work]: { driver: claudeDriver } },
      }),
    ).toEqual({ instanceId: work, model: opus, options: low });
  });

  it("is the default for new threads where Opus 5.6 is missing, hidden or disabled", () => {
    expect(resolve([provider(claude, "claude-opus-5-5")])).toEqual(codex);
    expect(
      resolve([provider(claude, opus)], {
        providerInstances: { [claude]: { driver: claudeDriver, enabled: false } },
      }),
    ).toEqual(codex);
    expect(
      resolve([provider(claude, opus)], {
        providerModelPreferences: { [claude]: { hiddenModels: [opus], modelOrder: [] } },
      }),
    ).toEqual(codex);
  });

  it("is never a saved Opus 5.6 that is hidden, signed out or unavailable", () => {
    const defaultModelSelection = { instanceId: claude, model: opus };
    expect(
      resolve([provider(claude, opus)], {
        defaultModelSelection,
        providerModelPreferences: { [claude]: { hiddenModels: [opus], modelOrder: [] } },
      }),
    ).toEqual(codex);
    for (const state of [
      { auth: { status: "unauthenticated" } },
      { availability: "unavailable" },
    ] as const) {
      expect(resolve([provider(claude, opus, state)], { defaultModelSelection })).toEqual(codex);
    }
  });

  it("is the configured fallback only while the usage limit is reached", () => {
    const limited = [provider(claude, opus, exhausted)];
    const settings = { fallbackModelSelection: codex };
    expect(resolve(limited, settings)).toEqual(codex);
    expect(resolve(limited)).toMatchObject({ model: opus });
    expect(resolve(limited, settings, now + 3 * 3_600_000)).toMatchObject({ model: opus });
  });
});

describe("workspace for a new chat", () => {
  const workspace = (
    id: string,
    workspaceRoot: string,
    trackedFolders: ReadonlyArray<{ readonly path: string; readonly name: string }> = [],
  ) => ({ id, workspaceRoot, trackedFolders }) as unknown as EnvironmentProject;
  const thread = (projectId: string, updatedAt: string) =>
    ({ projectId, updatedAt }) as unknown as EnvironmentThreadShell;
  const workspaces = [
    workspace("notes", "/home/me/notes"),
    workspace("web", "/home/me/Evergreen-Shop"),
    workspace("api", "C:\\code\\api"),
  ];
  const resolve = (
    repos: ReadonlyArray<string>,
    projectThreads: ReadonlyArray<EnvironmentThreadShell> = [],
    environmentThreads: ReadonlyArray<EnvironmentThreadShell> = [],
  ) => resolveTopicProjectWorkspace({ repos, workspaces, projectThreads, environmentThreads })?.id;

  it("prefers a linked repo, then the latest chat, then any workspace", () => {
    const elsewhere = [thread("notes", "2026-01-02")];
    expect(resolve(["missing", "evergreen-shop"], elsewhere)).toBe("web");
    expect(resolve(["api"], elsewhere)).toBe("api");
    expect(resolve([], [thread("notes", "2026-01-01"), thread("api", "2026-01-02")])).toBe("api");
    expect(resolve(["missing"], [], elsewhere)).toBe("notes");
    expect(resolve([])).toBe("notes");
  });
});

it("previews the words of a Markdown file and leaves out empty sections", () => {
  expect(markdownPreview("# Kites: memory\n\n## Current state\n\n## Decisions\n")).toBe("");
  expect(markdownPreview("# Kites\n\n## Rules\n- Use **bun**\n  - Run `check`\n\n## Later\n")).toBe(
    "Rules\n• Use bun\n  • Run check",
  );
});

it("turns note titles into names the server accepts", () => {
  expect(noteFileName("  Launch plan ")).toBe("Launch plan.md");
  expect(noteFileName("a/b: notes.txt")).toBe("a-b- notes.txt");
  expect(noteFileName(" ..  ")).toBe("");
});

describe("thread menu", () => {
  const threadId = ThreadId.make("thread");
  const project = (slug: string, extra: Partial<TopicProjectListItem> = {}) =>
    ({
      slug,
      name: slug.toUpperCase(),
      threadIds: [],
      suggestedThreadIds: [],
      ...extra,
    }) as unknown as TopicProjectListItem;
  const menu = (projects: ReadonlyArray<TopicProjectListItem> | null, canEdit = true) =>
    buildTopicProjectMenuItems({ projects, threadId, canEdit }, mSource);

  it("is absent on a server without projects", () => {
    expect(menu(null)).toEqual([]);
  });

  it("lists projects explicitly without suggestions and offers removal only once assigned", () => {
    const [add, ...rest] = menu([
      project("kites"),
      project("evergreen", { suggestedThreadIds: [threadId] }),
    ]);
    expect(rest).toEqual([]);
    expect(add?.children?.map((item) => item.id)).toEqual([
      "topic-project:kites",
      "topic-project:evergreen",
      "topic-project-new",
    ]);

    const [move, remove] = menu([
      project("kites", { threadIds: [threadId] }),
      project("evergreen"),
    ]);
    expect(move?.children?.map((item) => item.id)).toEqual([
      "topic-project:evergreen",
      "topic-project-new",
    ]);
    expect(remove).toMatchObject({ id: "topic-project-remove", detail: "KITES" });
  });

  it("locks every item for a read-only connection", () => {
    const items = menu([project("kites", { threadIds: [threadId] })], false);
    expect(items.every((item) => item.disabled)).toBe(true);
    expect(items[0]?.children?.every((item) => item.disabled)).toBe(true);
  });
});

describe("main chat", () => {
  const [here, mac] = [EnvironmentId.make("here"), EnvironmentId.make("mac")];
  const chat = (
    name: string,
    environmentId: EnvironmentId = here,
    extra: Partial<EnvironmentThreadShell> = {},
  ) =>
    ({
      id: ThreadId.make(name),
      environmentId,
      title: name,
      archivedAt: null,
      settledOverride: null,
      latestUserMessageAt: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
      lineage: { rootThreadId: name, parentThreadId: null, relationshipToParent: null },
      ...extra,
    }) as unknown as EnvironmentThreadShell;
  const project = (
    ...copies: ReadonlyArray<[EnvironmentId, string | null, ReadonlyArray<string>]>
  ) =>
    ({
      copies: copies.map(([environmentId, coordinatorThreadId, threadIds]) => ({
        environmentId,
        project: { coordinatorThreadId, threadIds },
      })),
      assignedThreadIds: copies.flatMap(([, , threadIds]) => threadIds),
    }) as unknown as TopicProject;
  const byId = (...threads: ReadonlyArray<EnvironmentThreadShell>) =>
    new Map(threads.map((thread) => [thread.id, [thread]]));
  const lead = chat("lead", here, { captain: { promotedAt: "2026-01-01T00:00:00.000Z" } });

  it("lists every other chat, also a main one no sidebar row opens", () => {
    // Older projects can name a main chat that is not among their threads.
    const led = project([here, "lead", ["lead", "worker", "old"]], [mac, "mac-lead", []]);
    const threads = byId(lead, chat("worker"), chat("old"), chat("mac-lead", mac));
    expect(
      otherTopicProjectChats(led, threads, new Set(["here:worker"])).map(({ id }) => id),
    ).toEqual(["old", "mac-lead"]);
  });

  it("hands a thread that joins to the captain on its own machine", () => {
    const led = project([here, "lead", ["lead"]], [mac, null, []]);
    const threads = byId(lead);
    expect(captainForProjectMove(led, chat("moved"), threads)).toBe(lead);
    expect(captainForProjectMove(led, chat("moved", mac), threads)).toBeNull();
    expect(captainForProjectMove(led, lead, threads)).toBeNull();
    const plain = byId(chat("lead"));
    expect(captainForProjectMove(led, chat("moved"), plain)).toBeNull();
  });

  it("offers the captain role to the main chat, or to the only one", () => {
    const [main, member] = [chat("lead"), chat("member")];
    const led = project([here, "lead", ["lead", "member"]]);
    expect(projectCaptainOffer(led, main, byId(main, member))).toBe("main");
    expect(projectCaptainOffer(led, member, byId(main, member))).toBeNull();
    expect(projectCaptainOffer(led, lead, byId(lead, member))).toBeNull();
    const plain = project([here, null, ["member"]]);
    expect(projectCaptainOffer(plain, member, byId(member))).toBe("only");
    const pair = project([here, null, ["lead", "member"]]);
    expect(projectCaptainOffer(pair, member, byId(main, member))).toBeNull();
  });
});
