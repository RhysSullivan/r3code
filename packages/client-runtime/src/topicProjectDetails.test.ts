import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TopicProjectListItem } from "@t3tools/contracts/topicProject";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./state/shell.ts";
import {
  isTopicProjectText,
  otherProjectChats,
  projectCaptainFor,
  topicProjectNoteFileName,
  topicProjectPreview,
  withoutProjectCoordinators,
} from "./topicProjectDetails.ts";
import {
  indexTopicProjectThreadsById,
  mergeTopicProjects,
  planTopicProjectMove,
  projectCoordinatorThreadKeys,
  resolveProjectCoordinatorThread,
  topicProjectCapacity,
  topicProjectThreads,
} from "./topicProjects.ts";

const STUDIO = EnvironmentId.make("env-studio");
const MAC = EnvironmentId.make("env-mac");
const thread = (id: string) => ThreadId.make(id);

const kbStats = {
  knowledgeTokens: 0,
  searchThreshold: 50_000,
  maxTokens: 2_000_000,
  useSearch: false,
  fileCount: 0,
  docCount: 0,
  reportCount: 0,
};

function item(slug: string, fields: Partial<TopicProjectListItem> = {}): TopicProjectListItem {
  return {
    slug,
    name: slug,
    summary: "",
    repos: [],
    memoryGeneralEnabled: true,
    coordinatorThreadId: null,
    threadIds: [],
    suggestedThreadIds: [],
    effectiveThreadIds: [],
    kbStats,
    openAskCount: 0,
    reportCount: 0,
    topicCount: 0,
    updatedAt: "2026-12-26T00:00:00.000Z",
    ...fields,
  };
}

const makeThread = (
  id: string,
  fields: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell =>
  ({
    environmentId: STUDIO,
    id: thread(id),
    projectId: ProjectId.make("folder"),
    title: id,
    lineage: { rootThreadId: thread(id), parentThreadId: null, relationshipToParent: null },
    archivedAt: null,
    settledOverride: null,
    latestUserMessageAt: null,
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...fields,
  }) as EnvironmentThreadShell;

const hosts = [
  { environmentId: STUDIO, label: "home-server", connected: true },
  { environmentId: MAC, label: "MacBook", connected: true },
];

const projects = mergeTopicProjects(
  new Map([
    [
      MAC,
      [
        item("evergreen", { name: "Evergreen", threadIds: [thread("mac-1")] }),
        item("kite-repair", { suggestedThreadIds: [thread("studio-1"), thread("mac-2")] }),
      ],
    ],
    [
      STUDIO,
      [
        item("evergreen", {
          name: "Evergreen",
          repos: ["evergreen-shop"],
          threadIds: [thread("studio-1")],
        }),
        item("kite-repair", { name: "Kite repair" }),
        item("paper-boats", { name: "Paper Boats" }),
      ],
    ],
  ]),
  hosts,
);

describe("topic projects across machines", () => {
  it("joins a project's copies, with the main machine's first, ignoring suggestions", () => {
    expect(
      projects.map(({ slug, name, primary, copies, assignedThreadIds }) => ({
        slug,
        name,
        primary: primary.environmentId,
        copies: copies.length,
        assignedThreadIds,
      })),
    ).toEqual([
      {
        slug: "evergreen",
        name: "Evergreen",
        primary: STUDIO,
        copies: 2,
        assignedThreadIds: ["studio-1", "mac-1"],
      },
      {
        slug: "kite-repair",
        name: "Kite repair",
        primary: STUDIO,
        copies: 2,
        assignedThreadIds: [],
      },
      {
        slug: "paper-boats",
        name: "Paper Boats",
        primary: STUDIO,
        copies: 1,
        assignedThreadIds: [],
      },
    ]);
  });

  it("files a thread on its own machine and clears it from projects elsewhere", () => {
    expect(
      planTopicProjectMove(projects, { environmentId: MAC, id: thread("studio-1") }, "kite-repair"),
    ).toEqual([
      { environmentId: MAC, slug: "kite-repair", action: "assign" },
      { environmentId: STUDIO, slug: "evergreen", action: "unassign" },
    ]);
    // The Mac has no copy of this project.
    expect(
      planTopicProjectMove(projects, { environmentId: MAC, id: thread("new") }, "paper-boats"),
    ).toEqual([{ environmentId: STUDIO, slug: "paper-boats", action: "assign" }]);
    expect(
      planTopicProjectMove(projects, { environmentId: STUDIO, id: thread("studio-1") }, null),
    ).toEqual([{ environmentId: STUDIO, slug: "evergreen", action: "unassign" }]);
  });

  it("lists loaded threads latest first, settled last, and leaves out archived ones", () => {
    const listed = topicProjectThreads(
      {
        copies: projects[0]!.copies,
        assignedThreadIds: ["settled", "old", "new", "gone", "archived"].map(thread),
      },
      indexTopicProjectThreadsById([
        makeThread("old", { updatedAt: "2026-07-01T00:00:00.000Z" }),
        makeThread("new", { updatedAt: "2026-07-02T00:00:00.000Z" }),
        makeThread("settled", {
          updatedAt: "2026-07-03T00:00:00.000Z",
          settledOverride: "settled",
        }),
        makeThread("archived", { archivedAt: "2026-07-04T00:00:00.000Z" }),
      ]),
    );
    expect(listed.map(({ id }) => id)).toEqual(["new", "old", "settled"]);
  });
});

describe("a project's main chat", () => {
  const captain = { promotedAt: "2026-12-28T00:00:00.000Z" };
  const [coordinated] = mergeTopicProjects(
    new Map([
      [
        STUDIO,
        [
          item("evergreen", {
            coordinatorThreadId: thread("main"),
            threadIds: ["main", "agent", "legacy"].map(thread),
          }),
        ],
      ],
      [
        MAC,
        [
          item("evergreen", {
            coordinatorThreadId: thread("mac-main"),
            threadIds: [thread("mac-main")],
          }),
        ],
      ],
    ]),
    hosts,
  );
  const project = coordinated!;
  const main = makeThread("main", { captain });
  const macMain = makeThread("mac-main", { environmentId: MAC });
  const shells = [main, makeThread("agent"), makeThread("legacy"), macMain, makeThread("ordinary")];
  const threadsById = indexTopicProjectThreadsById(shells);

  it("leaves main chats out of the thread list, whichever machine names them", () => {
    const keys = projectCoordinatorThreadKeys([project]);
    expect(withoutProjectCoordinators(shells, keys).map(({ id }) => id)).toEqual([
      "agent",
      "legacy",
      "ordinary",
    ]);
    // Lists compare by identity, so nothing to leave out must not look like a change.
    const ordinary = [makeThread("ordinary")];
    expect(withoutProjectCoordinators(ordinary, keys)).toBe(ordinary);
  });

  it("lists every chat that has no other place, including another machine's main one", () => {
    const coordinator = resolveProjectCoordinatorThread(project, threadsById);
    expect(coordinator?.id).toBe("main");
    const listed = (main: typeof coordinator) =>
      otherProjectChats(project, threadsById, main, new Set([thread("agent")]))
        .map(({ id }) => id)
        .sort();
    expect(listed(coordinator)).toEqual(["legacy", "mac-main"]);
    expect(listed(undefined)).toEqual(["agent", "legacy", "mac-main", "main"]);
  });

  it("hands a moved thread to the captain on its own machine only", () => {
    expect(projectCaptainFor(project, makeThread("ordinary"), threadsById)?.id).toBe("main");
    // The Mac's main chat is no captain, and the one on the other machine cannot run it.
    expect(
      projectCaptainFor(project, makeThread("ordinary", { environmentId: MAC }), threadsById),
    ).toBeUndefined();
    expect(projectCaptainFor(project, main, threadsById)).toBeUndefined();
  });
});

it("measures room against the search threshold, then against the project's limit", () => {
  expect(topicProjectCapacity(kbStats)).toEqual({ limitTokens: 50_000, percent: 0 });
  expect(topicProjectCapacity({ ...kbStats, knowledgeTokens: 25_000 }).percent).toBe(50);
  expect(topicProjectCapacity({ ...kbStats, knowledgeTokens: 60_000, useSearch: true })).toEqual({
    limitTokens: 2_000_000,
    percent: 3,
  });
});

it("names a note's file after its title", () => {
  expect(topicProjectNoteFileName("  Launch: plan / v2.md ")).toBe("Launch plan v2.md");
  expect(topicProjectNoteFileName("../..")).toBeNull();
});

it("previews written text without the heading that repeats its title", () => {
  expect(topicProjectPreview("# Memory\n\n- Ship on Friday\n- Use Bun\n")).toBe(
    "Ship on Friday Use Bun",
  );
  expect(topicProjectPreview("# Memory\n")).toBeNull();
  expect(topicProjectPreview(" \n")).toBeNull();
  expect(topicProjectPreview("a".repeat(500))).toBe(`${"a".repeat(100)}…`);
});

it("takes text files and refuses ones that did not decode", () => {
  expect(isTopicProjectText("naïve plan 🚀")).toBe(true);
  expect(isTopicProjectText("PK\u0003\0")).toBe(false);
  expect(isTopicProjectText("\uFFFDPNG")).toBe(false);
});
