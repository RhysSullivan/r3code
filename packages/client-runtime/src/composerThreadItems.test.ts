import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  matchComposerEnvironmentItems,
  matchComposerProjectAndThreadItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
  type ComposerProjectCandidate,
  type ComposerThreadCandidate,
} from "./composerThreadItems.ts";
import { settleComposerSearch } from "./composerEditor/triggerContinuation.ts";
import { makeThreadOpenLedger } from "./state/threadSearch.ts";
import type { TopicProject } from "./topicProjects.ts";

const environmentId = EnvironmentId.make("env-composer");

it("references projects by their host folder, leaving out other machines, archives and scratch", () => {
  const project: ComposerProjectCandidate = {
    id: ProjectId.make("common"),
    environmentId,
    title: "Common library",
    workspaceRoot: "/work/Shared code",
  };
  const projects = [
    project,
    { ...project, id: ProjectId.make("remote"), environmentId: EnvironmentId.make("other") },
    { ...project, id: ProjectId.make("archived"), archivedAt: "2026-10-01T00:00:00.000Z" },
    { ...project, id: ProjectId.make("scratch"), isScratch: true as const },
  ];
  const expected = [
    {
      id: "project:env-composer:common",
      type: "path",
      path: "/work/Shared code",
      label: "Common library",
      description: "Folder · /work/Shared code",
    },
  ];
  expect(matchComposerProjectItems({ projects, environmentId, query: " COMMON " })).toEqual(
    expected,
  );
  expect(matchComposerProjectItems({ projects, environmentId, query: "shared" })).toEqual(expected);
  expect(matchComposerProjectItems({ projects, environmentId, query: "" })).toEqual([]);
  expect(matchComposerProjectItems({ projects, environmentId, query: "missing" })).toEqual([]);

  const crowded = [
    ...["web-a", "web-b", "web-c", "web-d", "web-e"].map((name) => ({
      ...project,
      id: ProjectId.make(name),
      title: name,
      workspaceRoot: `/work/${name}`,
    })),
    { ...project, id: ProjectId.make("web"), title: "Web", workspaceRoot: "/work/site" },
    { ...project, id: ProjectId.make("folder"), title: "Site", workspaceRoot: "/work/web" },
  ];
  expect(
    matchComposerProjectItems({ projects: crowded, environmentId, query: "web" }).map(
      (item) => item.label,
    ),
  ).toEqual(["Web", "Site", "web-a", "web-b", "web-c"]);
});

function shell(
  id: string,
  title: string,
  overrides: Partial<ComposerThreadCandidate> = {},
): ComposerThreadCandidate {
  return {
    environmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    opens: null,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...overrides,
  };
}

it("ranks thread mentions like the palette and leaves out subagent, remote-delegate, and departed threads", () => {
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("newer-mid-word", "Remodel the settings page", {
        updatedAt: "2026-10-20T00:00:00.000Z",
      }),
      shell("word", "Fix model picker"),
      shell("subagent", "Model review", {
        lineage: {
          rootThreadId: ThreadId.make("word"),
          parentThreadId: ThreadId.make("word"),
          relationshipToParent: "subagent",
        },
      }),
      shell("remote-delegate", "Model task", {
        delegatedFrom: {
          environmentId: EnvironmentId.make("env-parent"),
          threadId: ThreadId.make("parent"),
          title: "Model task",
        },
      }),
      shell("departed", "Model handoff", {
        handoff: {
          handoffId: "h-1",
          state: "departed",
          environmentId: EnvironmentId.make("env-dest"),
          label: "Dest",
          threadId: ThreadId.make("dest"),
        },
      }),
      shell("other-environment", "Model docs", { environmentId: EnvironmentId.make("env-other") }),
    ],
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "model",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map((item) => item.thread.threadId)).toEqual(["word", "newer-mid-word"]);
});

it("also offers threads on linked machines, naming the machine, but no other machine's", () => {
  const vps = EnvironmentId.make("env-vps");
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("here", "Deploy script"),
      shell("there", "Deploy script", { environmentId: vps }),
      shell("unlinked", "Deploy notes", { environmentId: EnvironmentId.make("env-unlinked") }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: null,
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map(({ thread, label, description }) => ({ thread, label, description }))).toEqual([
    { thread: { environmentId, threadId: "here" }, label: "Deploy script", description: "Thread" },
    {
      thread: { environmentId: vps, threadId: "there" },
      label: "Deploy script",
      description: "Thread on Hetzner VPS",
    },
  ]);

  const sameIdItems = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("same", "Deploy script"),
      shell("same", "Deploy script", { environmentId: vps }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: ThreadId.make("same"),
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(sameIdItems.map(({ thread, description }) => ({ thread, description }))).toEqual([
    {
      thread: { environmentId: vps, threadId: "same" },
      description: "Thread on Hetzner VPS",
    },
  ]);
});

it("offers a thread found by a typo only when no other result holds the typed text", () => {
  const offered = (query: string, others: ReadonlyArray<{ label: string; path?: string }>) => {
    const threads = matchComposerThreadItems({
      threadOpens: makeThreadOpenLedger(),
      shells: [shell("attract", "Trial attract demos"), shell("remodel", "Remodel settings")],
      environmentId,
      linkedEnvironments: new Map(),
      excludeThreadId: null,
      query,
      now: Date.parse("2026-10-23T00:00:00.000Z"),
    });
    return settleComposerSearch({
      trigger: { kind: "path", query, rangeStart: 0, rangeEnd: query.length + 1 },
      results: [...threads, ...others],
      isPending: false,
    }).items.map((item) => item.label);
  };
  const file = { label: "index.ts", path: "src/astra/index.ts" };
  const unrelated = { label: "aStreamReader.ts", path: "src/aStreamReader.ts" };
  expect(offered("astra", [file])).toEqual(["index.ts"]);
  expect(offered("astra", [unrelated])).toEqual(["Trial attract demos", "aStreamReader.ts"]);
  // The typo pass also finds text inside a word, which is a real match.
  expect(offered("model", [{ label: "model.ts" }])).toEqual(["Remodel settings", "model.ts"]);
});

describe("Claude Projects in the @ menu", () => {
  const vps = EnvironmentId.make("env-vps");
  const copy = (
    copyEnvironmentId: EnvironmentId,
    slug: string,
    name: string,
    coordinatorThreadId: string | null,
    threadIds: ReadonlyArray<string> = [],
  ): TopicProject["copies"][number] => ({
    environmentId: copyEnvironmentId,
    project: {
      slug,
      name,
      summary: "",
      repos: [],
      memoryGeneralEnabled: true,
      coordinatorThreadId: coordinatorThreadId === null ? null : ThreadId.make(coordinatorThreadId),
      threadIds: threadIds.map((id) => ThreadId.make(id)),
      suggestedThreadIds: [],
      effectiveThreadIds: [],
      kbStats: {
        knowledgeTokens: 0,
        searchThreshold: 50_000,
        maxTokens: 2_000_000,
        useSearch: false,
        fileCount: 0,
        docCount: 0,
        reportCount: 0,
      },
      openAskCount: 0,
      reportCount: 0,
      topicCount: 0,
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  });
  const merged = (...copies: ReadonlyArray<TopicProject["copies"][number]>): TopicProject => ({
    slug: copies[0]!.project.slug,
    name: copies[0]!.project.name,
    primary: copies[0]!,
    copies,
    assignedThreadIds: copies.flatMap(({ project }) => project.threadIds),
  });
  const offered = (
    projects: ReadonlyArray<TopicProject>,
    shells: ReadonlyArray<ComposerThreadCandidate>,
    query = "evergreen",
  ) =>
    matchComposerProjectAndThreadItems({
      threadOpens: makeThreadOpenLedger(),
      shells,
      projects,
      environmentId,
      linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
      excludeThreadId: null,
      query,
      now: Date.parse("2026-10-23T00:00:00.000Z"),
    });
  const rows = (...args: Parameters<typeof offered>) =>
    offered(...args).map((item) => `${item.label} | ${item.description}`);

  it("puts the project first and lets it stand for its main chat, not its other chats", () => {
    const shells = [
      shell("main", "Evergreen", { latestUserMessageAt: "2026-10-22T23:00:00.000Z" }),
      shell("old", "Evergreen"),
      shell("worker", "Evergreen Hedges", { latestUserMessageAt: "2026-10-22T23:00:00.000Z" }),
    ];
    const evergreen = merged(
      copy(environmentId, "evergreen", "Evergreen", "main", ["main", "worker"]),
    );
    expect(offered([evergreen], shells)[0]).toEqual({
      icon: null,
      id: "topic-project:env-composer:evergreen",
      type: "project",
      project: { environmentId, slug: "evergreen", name: "Evergreen", mainThreadId: "main" },
      label: "Evergreen",
      description: "Project",
      matchedByTypo: false,
    });
    expect(rows([evergreen], shells)).toEqual([
      "Evergreen | Project",
      "Evergreen | Thread",
      "Evergreen Hedges | Thread",
    ]);
    // Once the project is deleted, or on a server that takes none, its main chat is a thread again.
    expect(rows([], shells)).toHaveLength(3);
    expect(rows([], shells).every((row) => row.includes("| Thread"))).toBe(true);
  });

  it("puts a better thread match above a weaker project match", () => {
    const shells = [shell("exact", "Trails"), shell("prefix", "Trailside tables")];
    const project = merged(copy(environmentId, "trails", "Evergreen Trails", null));
    expect(rows([project], shells, "trails")).toEqual([
      "Trails | Thread",
      "Evergreen Trails | Project",
      "Trailside tables | Thread",
    ]);
  });

  it("finds a renamed project by its new name, under the slug it keeps", () => {
    const renamed = merged(copy(environmentId, "new-project-1", "Hardware", "main"));
    const shells = [shell("main", "Hardware")];
    expect(offered([renamed], shells, "new-project")).toEqual([]);
    expect(offered([renamed], shells, "hardware")).toMatchObject([
      { type: "project", project: { slug: "new-project-1", name: "Hardware" } },
    ]);
  });

  it("offers a project without a live main chat, and one whose main chat is not loaded", () => {
    const mainThreadId = (coordinator: string | null, shells: ComposerThreadCandidate[]) =>
      offered([merged(copy(environmentId, "evergreen", "Evergreen", coordinator))], shells).map(
        (item) => (item.type === "project" ? item.project.mainThreadId : item.id),
      );
    expect(mainThreadId(null, [])).toEqual([null]);
    expect(mainThreadId("unloaded", [])).toEqual(["unloaded"]);
    expect(
      mainThreadId("gone", [
        shell("gone", "Evergreen", { archivedAt: "2026-10-20T00:00:00.000Z" }),
      ]),
    ).toEqual([null]);
  });

  it("names a linked machine's project and leaves out machines the agent cannot reach", () => {
    const unlinked = EnvironmentId.make("env-unlinked");
    const linked = merged(
      copy(unlinked, "evergreen", "Evergreen", "unlinked-main"),
      copy(vps, "evergreen", "Evergreen", "vps-main"),
    );
    const shells = [
      shell("vps-main", "Evergreen", { environmentId: vps }),
      shell("unlinked-main", "Evergreen", { environmentId: unlinked }),
    ];
    expect(offered([linked], shells)).toMatchObject([
      {
        description: "Project on Hetzner VPS",
        project: { environmentId: vps, mainThreadId: "vps-main" },
      },
    ]);
    expect(offered([merged(copy(unlinked, "evergreen", "Evergreen", null))], [])).toEqual([]);
  });

  it("tells threads with one title apart by project, else by when they were used", () => {
    const other = merged(copy(environmentId, "bloom", "Bloom", "bloom-main", ["in-project"]));
    expect(
      rows([other], [shell("in-project", "Evergreen plan"), shell("loose", "Evergreen plan")]),
    ).toEqual(["Evergreen plan | Thread · Bloom", "Evergreen plan | Thread"]);
    expect(
      rows(
        [],
        [
          shell("recent", "Evergreen plan", { latestUserMessageAt: "2026-10-20T00:00:00.000Z" }),
          shell("older", "Evergreen plan", { latestUserMessageAt: "2026-10-13T00:00:00.000Z" }),
        ],
      ),
    ).toEqual(["Evergreen plan | Thread · 3d ago", "Evergreen plan | Thread · 10d ago"]);
    const sameDay = rows(
      [],
      [
        shell("morning", "Evergreen plan", { latestUserMessageAt: "2026-10-13T07:00:00.000Z" }),
        shell("night", "Evergreen plan", { latestUserMessageAt: "2026-10-13T09:30:00.000Z" }),
      ],
    );
    expect(new Set(sameDay).size).toBe(2);
  });
});

describe("matchComposerEnvironmentItems", () => {
  const environments = [
    { environmentId: EnvironmentId.make("env-here"), label: "Laptop", machine: "laptop" },
    { environmentId: EnvironmentId.make("env-vps"), label: "Hetzner VPS", machine: "cloud" },
    { environmentId: EnvironmentId.make("env-mini"), label: "Mac mini", machine: "mac-mini" },
  ] as const;

  it("offers the other machines matching the query, never the composer's own", () => {
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "  vps ",
      }),
    ).toEqual([
      {
        id: "environment:env-vps",
        type: "environment",
        environmentId: "env-vps",
        machine: "cloud",
        label: "Hetzner VPS",
        description: "Machine",
      },
    ]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "lap",
      }),
    ).toEqual([]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "",
      }),
    ).toEqual([]);
    const labelsFor = (label: string, query: string) =>
      matchComposerEnvironmentItems({
        environments: [
          { environmentId: EnvironmentId.make("env-other"), label, machine: "laptop" },
        ],
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query,
      }).map((item) => item.label);
    expect(labelsFor("Ada’s MacBook Pro", "ada's")).toEqual(["Ada’s MacBook Pro"]);
    expect(labelsFor("Café Mac", "cafe")).toEqual(["Café Mac"]);
  });
});
