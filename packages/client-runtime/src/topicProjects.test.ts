import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  mergeTopicProjectNestings,
  mergeTopicProjectOrders,
  NO_TOPIC_PROJECT_NESTING,
  type TopicProjectListItem,
  type TopicProjectNesting,
  type TopicProjectOrder,
} from "@t3tools/contracts/topicProject";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject, EnvironmentThreadShell } from "./state/shell.ts";
import { captainMenuState } from "./state/captain.ts";
import {
  changedTopicProjects,
  findProjectForThread,
  indexTopicProjectThreadsById,
  mergeTopicProjects,
  newTopicProjectSubmission,
  orderTopicProjectHosts,
  planTopicProjectMove,
  projectCoordinatorThreadKeys,
  resolveProjectCoordinatorThread,
  resolveProjectMention,
  resolveTopicProjectWorkspace,
  stripLeadingMarkdownHeading,
  topicProjectOrderWrites,
  topicProjectThreads,
  type TopicProjectHost,
  type TopicProjectLists,
  topicProjectIcon,
} from "./topicProjects.ts";
import {
  planTopicProjectEverything,
  planTopicProjectNest,
  planTopicProjectRemoval,
  topicProjectBranch,
  topicProjectDropAt,
  type TopicProjectMove,
  topicProjectRows,
} from "./topicProjectTree.ts";

const envStudio = EnvironmentId.make("env-studio");
const envMac = EnvironmentId.make("env-mac");
const envMini = EnvironmentId.make("env-mini");

const makeListItem = (
  slug: string,
  name: string,
  overrides: Partial<TopicProjectListItem> = {},
): TopicProjectListItem => ({
  slug,
  name,
  summary: "",
  repos: [],
  memoryGeneralEnabled: true,
  coordinatorThreadId: null,
  threadIds: [],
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
  updatedAt: "2026-12-28T00:00:00.000Z",
  ...overrides,
});

const makeThread = (
  environmentId: EnvironmentId,
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell =>
  ({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("proj-1"),
    title: id,
    archivedAt: null,
    settledOverride: null,
    latestUserMessageAt: "2026-12-28T10:00:00.000Z",
    updatedAt: "2026-12-28T10:00:00.000Z",
    ...overrides,
  }) as EnvironmentThreadShell;

describe("topicProjects client-runtime", () => {
  it("orders connected hosts first, and the one with the most projects ahead of its peers", () => {
    const hosts: TopicProjectHost[] = [
      { environmentId: envMini, label: "mini-server", connected: false },
      { environmentId: envMac, label: "My MacBook Pro", connected: true },
      { environmentId: envStudio, label: "home-server", connected: true },
    ];
    const items = (...slugs: ReadonlyArray<string>) =>
      slugs.map((slug) => makeListItem(slug, slug, { defaultHost: "my-macbook-pro.local" }));
    const ordered = (lists: TopicProjectLists) =>
      orderTopicProjectHosts(hosts, lists).map((host) => host.environmentId);
    expect(
      ordered(
        new Map([
          [envMini, items("a", "b", "c", "d")],
          [envMac, items("a")],
          [envStudio, items("a", "b", "c")],
        ]),
      ),
    ).toEqual([envStudio, envMac, envMini]);
    expect(ordered(new Map())).toEqual([envMac, envStudio, envMini]);
  });

  it("draws an image from the machine that has it, and leaves names to the apps", () => {
    const iconOf = (...icons: ReadonlyArray<string | undefined>) =>
      topicProjectIcon({
        copies: icons.map((icon, index) => ({
          environmentId: index === 0 ? envStudio : envMac,
          project: makeListItem("puzzles", "Puzzles", icon === undefined ? {} : { icon }),
        })),
      });
    expect(iconOf("gamepad-2", "joystick")).toBe("gamepad-2");
    expect(iconOf("shape:0 0 24 24;evenodd:M0 0L24 0V24Z")).toEqual({
      viewBox: "0 0 24 24",
      paths: [{ d: "M0 0L24 0V24Z", fillRule: "evenodd" }],
    });
    // Apps write a shape into an image, so anything but one stays a name nobody knows.
    const markup = 'shape:0 0 24 24;evenodd:M0 0"/><image href="x"/>';
    expect(iconOf(markup)).toBe(markup);
    expect(iconOf(undefined, "mask:0123456789abcdef")).toEqual({
      isMask: true,
      environmentId: envMac,
      resource: { _tag: "topic-project-icon", slug: "puzzles", revision: "0123456789abcdef" },
    });
  });

  it("merges duplicate project slugs across machines into one project and ignores suggestions", () => {
    const t1 = ThreadId.make("t-1");
    const t2 = ThreadId.make("t-2");
    const tSuggested = ThreadId.make("t-suggested");
    const lists = new Map<EnvironmentId, ReadonlyArray<TopicProjectListItem>>([
      [
        envStudio,
        [
          makeListItem("evergreen", "Evergreen", {
            threadIds: [t1],
            suggestedThreadIds: [tSuggested],
          }),
          makeListItem("orchard", "Orchard", {
            suggestedThreadIds: [tSuggested],
          }),
        ],
      ],
      [
        envMac,
        [
          makeListItem("evergreen", "Evergreen (old)", {
            threadIds: [t2],
          }),
        ],
      ],
    ]);

    const hosts = orderTopicProjectHosts(
      [
        { environmentId: envMac, label: "My MacBook Pro", connected: true },
        { environmentId: envStudio, label: "home-server", connected: true },
      ],
      lists,
    );
    const merged = mergeTopicProjects(lists, hosts);
    expect(merged.map((p) => p.slug)).toEqual(["evergreen", "orchard"]);

    const evergreen = merged[0]!;
    expect(evergreen.name).toBe("Evergreen");
    expect(evergreen.primary.environmentId).toBe(envStudio);
    expect(evergreen.copies.map((c) => c.environmentId)).toEqual([envStudio, envMac]);
    expect(evergreen.assignedThreadIds).toEqual([t1, t2]);

    const orchard = merged[1]!;
    expect(orchard.assignedThreadIds).toEqual([]);
  });

  it("aggregates assigned threads across all connected hosts and sorts active before settled", () => {
    const tActiveOld = makeThread(envStudio, "t-1", {
      updatedAt: "2026-12-28T09:00:00.000Z",
      latestUserMessageAt: "2026-12-28T09:00:00.000Z",
    });
    const tActiveNew = makeThread(envMac, "t-2", {
      updatedAt: "2026-12-28T11:00:00.000Z",
      latestUserMessageAt: "2026-12-28T11:00:00.000Z",
    });
    const tSettled = makeThread(envStudio, "t-3", {
      settledOverride: "settled",
      updatedAt: "2026-12-28T12:00:00.000Z",
      latestUserMessageAt: "2026-12-28T12:00:00.000Z",
    });

    const merged = mergeTopicProjects(
      new Map([
        [
          envStudio,
          [makeListItem("evergreen", "Evergreen", { threadIds: [tActiveOld.id, tSettled.id] })],
        ],
        [envMac, [makeListItem("evergreen", "Evergreen", { threadIds: [tActiveNew.id] })]],
      ]),
      [
        { environmentId: envStudio, label: "home-server", connected: true },
        { environmentId: envMac, label: "My MacBook Pro", connected: true },
      ],
    );

    const resolved = topicProjectThreads(
      merged[0]!,
      indexTopicProjectThreadsById([tActiveOld, tActiveNew, tSettled]),
    );
    expect(resolved.map((t) => t.id)).toEqual([tActiveNew.id, tActiveOld.id, tSettled.id]);
  });

  it("plans explicit moves onto the thread's host and unassigns stale copies", () => {
    const t1 = ThreadId.make("t-1");
    const merged = mergeTopicProjects(
      new Map([
        [
          envStudio,
          [
            makeListItem("evergreen", "Evergreen", { threadIds: [t1] }),
            makeListItem("orchard", "Orchard"),
          ],
        ],
        [envMac, [makeListItem("evergreen", "Evergreen"), makeListItem("orchard", "Orchard")]],
      ]),
      [
        { environmentId: envStudio, label: "home-server", connected: true },
        { environmentId: envMac, label: "My MacBook Pro", connected: true },
      ],
    );

    expect(planTopicProjectMove(merged, { environmentId: envMac, id: t1 }, "orchard")).toEqual([
      { environmentId: envMac, slug: "orchard", action: "assign" },
      { environmentId: envStudio, slug: "evergreen", action: "unassign" },
    ]);

    expect(planTopicProjectMove(merged, { environmentId: envStudio, id: t1 }, null)).toEqual([
      { environmentId: envStudio, slug: "evergreen", action: "unassign" },
    ]);
  });

  describe("coordinator chats", () => {
    const lead = ThreadId.make("lead");
    const macLead = ThreadId.make("mac-lead");
    const member = ThreadId.make("member");
    const [led, plain] = mergeTopicProjects(
      new Map([
        [
          envStudio,
          [
            makeListItem("led", "Led", { coordinatorThreadId: lead, threadIds: [lead] }),
            makeListItem("plain", "Plain", { threadIds: [member] }),
          ],
        ],
        [
          envMac,
          [makeListItem("led", "Led", { coordinatorThreadId: macLead, threadIds: [macLead] })],
        ],
      ]),
      [
        { environmentId: envStudio, label: "home-server", connected: true },
        { environmentId: envMac, label: "My MacBook Pro", connected: true },
      ],
    );
    const resolve = (...threads: ReadonlyArray<EnvironmentThreadShell>) => {
      const thread = resolveProjectCoordinatorThread(led!, indexTopicProjectThreadsById(threads));
      return thread && [thread.environmentId, thread.id];
    };

    it("opens the primary copy's, then any other machine's that is live", () => {
      const onMac = makeThread(envMac, macLead);
      const archived = { archivedAt: "2026-12-28T10:00:00.000Z" } as never;
      expect(resolve(onMac, makeThread(envStudio, lead))).toEqual([envStudio, lead]);
      expect(resolve(onMac, makeThread(envStudio, lead, archived))).toEqual([envMac, macLead]);
      // Synced project files can name a chat on another of the project's machines, but no others.
      expect(resolve(makeThread(envMac, lead))).toEqual([envMac, lead]);
      expect(resolve(makeThread(envMini, lead))).toBeUndefined();
      expect(resolveProjectCoordinatorThread(plain!, indexTopicProjectThreadsById([onMac]))).toBe(
        undefined,
      );
    });

    it("keys every one of them the way thread lists do", () => {
      expect(projectCoordinatorThreadKeys([led!, plain!])).toEqual(
        new Set(["env-studio:lead", "env-mac:lead", "env-studio:mac-lead", "env-mac:mac-lead"]),
      );
    });

    it("finds the project of a coordinator or assigned chat, on its own machine first", () => {
      const found = (environmentId: EnvironmentId, threadId: ThreadId) => {
        const match = findProjectForThread([led!, plain!], environmentId, threadId);
        return match && [match.project.slug, match.copy.environmentId];
      };
      expect(found(envMac, macLead)).toEqual(["led", envMac]);
      expect(found(envStudio, member)).toEqual(["plain", envStudio]);
      expect(found(envMini, member)).toEqual(["plain", envStudio]);
      expect(found(envStudio, ThreadId.make("other"))).toBeUndefined();
    });

    it("names a project to read again once its chat ends a turn or gets a new title", () => {
      const chat = (title: string, completedAt: string | null) =>
        makeThread(envStudio, lead, { title, latestRun: { completedAt } } as never);
      let marks: Parameters<typeof changedTopicProjects>[0] = new Map();
      const changed = (thread: EnvironmentThreadShell) => {
        const result = changedTopicProjects(marks, [led!, plain!], [thread]);
        marks = result.marks;
        return result.changed.map(({ environmentId, slug }) => [environmentId, slug]);
      };
      const first = "2026-12-28T10:00:00.000Z";
      expect(changed(chat("New Project", first))).toEqual([]);
      expect(changed(chat("New Project", null))).toEqual([]);
      expect(changed(chat("Groceries", null))).toEqual([[envStudio, "led"]]);
      expect(changed(chat("Groceries", "2026-12-28T10:05:00.000Z"))).toEqual([[envStudio, "led"]]);
      expect(changed(chat("Groceries", "2026-12-28T10:05:00.000Z"))).toEqual([]);
    });

    it("offers the captain role without Labs only to a project's coordinator", () => {
      const thread = {
        captain: null,
        lineage: { rootThreadId: lead, parentThreadId: null, relationshipToParent: null },
        delegatedFrom: undefined,
      } satisfies Parameters<typeof captainMenuState>[0];
      const promotedAt = "2026-12-28T10:00:00.000Z";
      expect(captainMenuState(thread, false)).toBeUndefined();
      expect(captainMenuState(thread, false, true)).toBe(false);
      expect(captainMenuState({ ...thread, captain: { promotedAt } }, false)).toBe(true);
    });
  });

  it("repeats a submission of the new-project form only for the same text", () => {
    let ids = 0;
    const submit = (
      name: string,
      context: string,
      previous: ReturnType<typeof newTopicProjectSubmission> = null,
    ) => newTopicProjectSubmission({ name, context }, previous, () => `id-${(ids += 1)}`);
    expect(submit("  ", "Work")).toBeNull();
    // The message goes out as typed, so only the name is tidied.
    const first = submit(" Onboarding ", "- Fix\n\n  setup\n");
    expect(first).toEqual({
      requestId: "id-1",
      name: "Onboarding",
      context: "- Fix\n\n  setup\n",
    });
    expect(submit("Onboarding", "- Fix\n\n  setup\n", first)).toBe(first);
    expect(submit("Onboarding", "Fix", first)?.requestId).toBe("id-2");
    expect(submit("Onboarding", " \n ")?.context).toBe("");
  });

  it("drops only a title line that opens a preview", () => {
    expect(stripLeadingMarkdownHeading("\n# Memory\r\n\r\n\n- Fact\n# Later")).toBe(
      "- Fact\n# Later",
    );
    expect(stripLeadingMarkdownHeading("# Memory")).toBe("");
    for (const text of ["", "## Current state\n\nLive", "#tag first", "Facts\n# Memory"]) {
      expect(stripLeadingMarkdownHeading(text)).toBe(text);
    }
  });

  it("resolves workspace through trackedFolders when repos live inside a mega-workspace", () => {
    const megaWorkspace = {
      id: ProjectId.make("ws-mega"),
      environmentId: envStudio,
      title: "agent-workspace",
      workspaceRoot: "/home/me/projects",
      trackedFolders: [{ path: "/home/me/projects/orchard", name: "orchard" }],
    } as unknown as EnvironmentProject;
    const otherWorkspace = {
      id: ProjectId.make("ws-other"),
      environmentId: envStudio,
      title: "scratch",
      workspaceRoot: "/tmp/scratch",
      trackedFolders: [],
    } as unknown as EnvironmentProject;

    expect(
      resolveTopicProjectWorkspace({
        repos: ["orchard"],
        workspaces: [otherWorkspace, megaWorkspace],
        projectThreads: [],
        environmentThreads: [],
      })?.id,
    ).toBe(megaWorkspace.id);
  });
});

describe("resolveProjectMention", () => {
  const mention = {
    environmentId: envStudio,
    slug: "evergreen",
    name: "Evergreen",
    mainThreadId: ThreadId.make("main"),
  };
  const now = (...items: ReadonlyArray<TopicProjectListItem>) =>
    resolveProjectMention(
      mention,
      mergeTopicProjects(new Map([[envStudio, items]]), [
        { environmentId: envStudio, label: "home-server", connected: true },
      ]),
      true,
    );

  it("follows a rename and a new main chat, and says when the project is gone", () => {
    expect(
      now(
        makeListItem("evergreen", "Evergreen Garden", {
          coordinatorThreadId: ThreadId.make("new-main"),
        }),
      ),
    ).toEqual({
      name: "Evergreen Garden",
      deleted: false,
      environmentId: envStudio,
      mainThreadId: "new-main",
    });
    expect(now(makeListItem("evergreen", "Evergreen"))).toEqual({
      name: "Evergreen",
      deleted: false,
      environmentId: envStudio,
      mainThreadId: null,
    });
    // Another project that took the name is not the one mentioned.
    expect(now(makeListItem("evergreen-2", "Evergreen"))).toEqual({
      name: "Evergreen",
      deleted: true,
      environmentId: envStudio,
      mainThreadId: null,
    });
  });

  it("keeps what the mention said where its machine's projects cannot be read", () => {
    expect(resolveProjectMention(mention, [], false)).toEqual({
      name: "Evergreen",
      deleted: false,
      environmentId: envStudio,
      mainThreadId: "main",
    });
  });

  it("uses another machine's copy when the mentioned one is offline or lost its own", () => {
    const projects = mergeTopicProjects(
      new Map([
        [
          envMac,
          [makeListItem("evergreen", "Evergreen", { coordinatorThreadId: ThreadId.make("mac") })],
        ],
      ]),
      [{ environmentId: envMac, label: "MacBook Pro", connected: true }],
    );
    for (const readable of [true, false]) {
      expect(resolveProjectMention(mention, projects, readable)).toEqual({
        name: "Evergreen",
        deleted: false,
        environmentId: envMac,
        mainThreadId: "mac",
      });
    }
  });
});

describe("the user's order of projects", () => {
  const hosts = orderTopicProjectHosts(
    [envStudio, envMac].map((environmentId) => ({ environmentId, label: "", connected: true })),
    new Map(),
  );
  const made = (slug: string, createdAt = "2026-01-01T00:00:00.000Z") =>
    makeListItem(slug, slug, { createdAt });
  const [apple, berry, cherry, date] = ["apple", "berry", "cherry", "date"].map((slug) =>
    made(slug),
  ) as [TopicProjectListItem, TopicProjectListItem, TopicProjectListItem, TopicProjectListItem];
  const NOW = Date.parse("2026-02-01T00:00:00.000Z");

  type Lists = Partial<Record<"studio" | "mac", ReadonlyArray<TopicProjectListItem>>>;
  const merge = ({ studio = [], mac = [] }: Lists, order: TopicProjectOrder = {}) =>
    mergeTopicProjects(
      new Map([
        [envStudio, studio],
        [envMac, mac],
      ]),
      hosts,
      order,
    );
  const slugs = (lists: Lists, order: TopicProjectOrder = {}) =>
    merge(lists, order).map(({ slug }) => slug);
  const move = (
    lists: Lists,
    order: TopicProjectOrder,
    slug: string,
    placement: "before" | "after",
    targetSlug: string,
    now = NOW,
  ) => {
    const change = planTopicProjectNest(
      { projects: merge(lists, order), order, nesting: NO_TOPIC_PROJECT_NESTING, now },
      { slug, from: null, to: null, beside: { slug: targetSlug, placement } },
    );
    return change === null ? order : mergeTopicProjectOrders([order, change.order]);
  };

  it("lists projects by name until the first move, then where the user put them", () => {
    const studio = [cherry, apple, berry, date];
    expect(slugs({ studio })).toEqual(["apple", "berry", "cherry", "date"]);
    let order = move({ studio }, {}, "date", "before", "berry");
    expect(slugs({ studio }, order)).toEqual(["apple", "date", "berry", "cherry"]);
    // Later moves write one place, so they do not disturb the rest.
    const next = move({ studio }, order, "apple", "after", "cherry", NOW + 1);
    expect(Object.keys(next).filter((slug) => next[slug] !== order[slug])).toEqual(["apple"]);
    order = next;
    expect(slugs({ studio }, order)).toEqual(["date", "berry", "cherry", "apple"]);
    // Work in a project, and a new name, leave it in place.
    const busy = { ...cherry, name: "Aardvark", updatedAt: "2027-01-01T00:00:00.000Z" };
    expect(slugs({ studio: [busy, apple, berry, date] }, order)).toEqual([
      "date",
      "berry",
      "cherry",
      "apple",
    ]);
    expect(move({ studio }, order, "date", "before", "berry")).toBe(order);
  });

  it("keeps any sequence of moves, however often one gap is split", () => {
    const studio = [apple, berry, cherry, date];
    let expected = slugs({ studio });
    let order: TopicProjectOrder = {};
    for (let step = 0; step < 600; step += 1) {
      const slug = expected[step % 2 === 0 ? 3 : 2]!;
      const targetSlug = expected[1]!;
      order = move({ studio }, order, slug, "before", targetSlug, NOW + step);
      expected = expected.filter((other) => other !== slug);
      expected.splice(1, 0, slug);
      expect(slugs({ studio }, order)).toEqual(expected);
    }
    for (const { key } of Object.values(order)) expect(key.length).toBeLessThanOrEqual(100);
  });

  it("puts new projects on top, newest first, and drops deleted ones", () => {
    let order = move({ studio: [apple, berry, cherry] }, {}, "cherry", "before", "apple");
    const older = made("older", "2026-03-01T00:00:00.000Z");
    const newer = made("newer", "2026-04-01T00:00:00.000Z");
    const studio = [apple, older, cherry, newer];
    expect(slugs({ studio }, order)).toEqual(["newer", "older", "cherry", "apple"]);
    // A move across them settles them where they stood.
    order = move(
      { studio },
      order,
      "apple",
      "after",
      "newer",
      Date.parse("2026-05-01T00:00:00.000Z"),
    );
    expect(slugs({ studio }, order)).toEqual(["newer", "apple", "older", "cherry"]);
    // A project made again under a deleted one's name is new, not back in its old place.
    const again = made("berry", "2026-06-01T00:00:00.000Z");
    expect(slugs({ studio: [...studio, again] }, order)[0]).toBe("berry");
  });

  it("holds a new project where it was dropped by a device whose clock is behind", () => {
    const studio = [apple, berry, made("new", "2026-02-01T00:05:00.000Z")];
    let order = move({ studio }, {}, "berry", "before", "apple");
    expect(slugs({ studio }, order)[0]).toBe("berry");
    order = move({ studio }, order, "new", "after", "apple", NOW);
    expect(slugs({ studio }, order)).toEqual(["berry", "apple", "new"]);
    order = move({ studio }, order, "new", "before", "berry", NOW - 60_000);
    expect(slugs({ studio }, order)).toEqual(["new", "berry", "apple"]);
  });

  it("agrees across machines, and brings one that was away up to date", () => {
    const studio = [apple, berry];
    const mac = [berry, cherry];
    const first = move({ studio, mac }, {}, "cherry", "before", "apple");
    expect(slugs({ studio, mac }, first)).toEqual(["cherry", "apple", "berry"]);
    // While the Mac sleeps its own project is not listed; the shared one is still listed once.
    const second = move({ studio }, first, "berry", "before", "apple", NOW + 1);
    expect(slugs({ studio }, second)).toEqual(["berry", "apple"]);
    // Back again, it knows only the first move, and the newer place wins from either side.
    expect(slugs({ studio, mac }, mergeTopicProjectOrders([first, second]))).toEqual(
      slugs({ studio, mac }, mergeTopicProjectOrders([second, first])),
    );
    expect(slugs({ studio, mac }, second)).toEqual(["cherry", "berry", "apple"]);
    expect(
      topicProjectOrderWrites(
        new Map([
          [envStudio, second],
          [envMac, first],
        ]),
        second,
      ),
    ).toEqual([{ environmentId: envMac, input: { berry: second.berry } }]);
  });

  it("does not take a machine's old projects for new ones when it was away for the first move", () => {
    const studio = [berry, cherry];
    const mac = [
      made("apple", "2025-06-01T00:00:00.000Z"),
      made("fresh", "2026-03-01T00:00:00.000Z"),
    ];
    const order = move({ studio }, {}, "cherry", "before", "berry");
    expect(slugs({ studio, mac }, order)).toEqual(["fresh", "cherry", "berry", "apple"]);
    // The next move places them all where they stand.
    const next = move({ studio, mac }, order, "cherry", "after", "berry", NOW + 1);
    expect(slugs({ studio, mac }, next)).toEqual(["fresh", "berry", "cherry", "apple"]);
    expect(Object.keys(next).sort()).toEqual(["apple", "berry", "cherry", "fresh"]);
  });

  it("keeps both moves when two devices make their first at the same time", () => {
    const studio = [apple, berry, cherry, date];
    const phone = move({ studio }, {}, "date", "before", "apple");
    const laptop = move({ studio }, {}, "berry", "after", "cherry", NOW + 1);
    const both = mergeTopicProjectOrders([laptop, phone]);
    expect(slugs({ studio }, both)).toEqual(["date", "apple", "cherry", "berry"]);
    expect(mergeTopicProjectOrders([phone, laptop])).toEqual(both);
  });
});

describe("projects under projects", () => {
  const NOW = Date.parse("2026-02-01T00:00:00.000Z");
  const hosts = [{ environmentId: envStudio, label: "", connected: true }];
  type State = {
    readonly slugs: ReadonlyArray<string>;
    readonly order: TopicProjectOrder;
    readonly nesting: TopicProjectNesting;
  };
  let clock = NOW;
  const arrangement = ({ slugs, order, nesting }: State) => ({
    projects: mergeTopicProjects(
      new Map([
        [
          envStudio,
          slugs.map((slug) => makeListItem(slug, slug, { createdAt: "2026-01-01T00:00:00.000Z" })),
        ],
      ]),
      hosts,
      order,
    ),
    order,
    nesting,
    now: clock,
  });
  const start = (...slugs: ReadonlyArray<string>): State => ({
    slugs,
    order: {},
    nesting: NO_TOPIC_PROJECT_NESTING,
  });
  const nest = (state: State, nesting: TopicProjectNesting): State => ({
    ...state,
    nesting: mergeTopicProjectNestings([state.nesting, nesting]),
  });
  const everything = (state: State, slug: string, on = true) =>
    nest(state, planTopicProjectEverything(arrangement(state), slug, on));
  const apply = (state: State, move: TopicProjectMove): State | null => {
    clock += 1;
    const change = planTopicProjectNest(arrangement(state), move);
    return (
      change && {
        ...nest(state, change.nesting),
        order: mergeTopicProjectOrders([state.order, change.order]),
      }
    );
  };
  const outline = (state: State, folded?: ReadonlySet<string>) =>
    topicProjectRows(arrangement(state), folded).map(
      ({ depth, project }) => `${"  ".repeat(depth)}${project.slug}`,
    );
  const branch = (state: State, slug: string) =>
    topicProjectBranch(arrangement(state), slug).map((project) => project.slug);

  it("shows every project under the one that shows everything, also ones made later", () => {
    const state = everything(start("borders", "chief", "evergreen", "trees"), "chief");
    expect(outline(state)).toEqual(["chief", "  borders", "  evergreen", "  trees"]);
    expect(outline({ ...state, slugs: [...state.slugs, "ukulele"] }).at(-1)).toBe("  ukulele");
    expect(branch(state, "chief")).toEqual(["chief", "borders", "evergreen", "trees"]);
    expect(branch(state, "evergreen")).toEqual(["evergreen"]);
    // Left out, it stands on its own; moved back in, it is there by default again.
    const out = apply(state, { slug: "trees", from: "chief", to: null })!;
    expect(outline(out)).toEqual(["chief", "  borders", "  evergreen", "trees"]);
    expect(branch(out, "chief")).not.toContain("trees");
    const back = apply(out, { slug: "trees", from: null, to: "chief" })!;
    expect(outline(back)).toEqual(outline(state));
    expect(outline(everything(back, "chief", false))).toEqual([
      "borders",
      "chief",
      "evergreen",
      "trees",
    ]);
  });

  it("keeps a project under several others the same project, in its own place under each", () => {
    let state = start("alpha", "beta", "one", "shared", "two");
    state = apply(state, { slug: "one", from: null, to: "alpha" })!;
    state = apply(state, { slug: "two", from: null, to: "beta" })!;
    state = apply(state, { slug: "shared", from: null, to: "alpha" })!;
    state = apply(state, {
      slug: "shared",
      from: null,
      to: "beta",
      beside: { slug: "two", placement: "before" },
      keep: true,
    })!;
    expect(outline(state)).toEqual(["alpha", "  one", "  shared", "beta", "  shared", "  two"]);
    // Reordering under one leaves the other alone.
    state = apply(state, {
      slug: "shared",
      from: "alpha",
      to: "alpha",
      beside: { slug: "one", placement: "before" },
    })!;
    state = apply(state, {
      slug: "shared",
      from: "beta",
      to: "beta",
      beside: { slug: "two", placement: "after" },
    })!;
    expect(outline(state)).toEqual(["alpha", "  shared", "  one", "beta", "  two", "  shared"]);
    // Both ways up lead to one of it.
    const all = everything({ ...state, slugs: [...state.slugs, "chief"] }, "chief");
    expect(branch(all, "chief")).toEqual(["chief", "alpha", "shared", "one", "beta", "two"]);
    // A deleted parent leaves it under the other, and lets go of the one it had alone.
    expect(outline({ ...state, slugs: ["alpha", "one", "shared", "two"] })).toEqual([
      "alpha",
      "  shared",
      "  one",
      "two",
    ]);
    const removed = nest(state, planTopicProjectRemoval(arrangement(state), "shared", "alpha"));
    expect(outline(removed)).toEqual(["alpha", "  one", "beta", "  two", "  shared"]);
  });

  it("never puts a project under itself, whatever two machines decided apart", () => {
    let state = start("a", "b", "c");
    state = apply(state, { slug: "b", from: null, to: "a" })!;
    state = apply(state, { slug: "c", from: null, to: "b" })!;
    expect(outline(state)).toEqual(["a", "  b", "    c"]);
    expect(outline(state, new Set(["b"]))).toEqual(["a", "  b"]);
    expect(apply(state, { slug: "a", from: null, to: "c" })).toBeNull();
    expect(apply(state, { slug: "a", from: null, to: "a" })).toBeNull();
    const elsewhere = nest(state, {
      links: { a: { c: { key: "n", at: clock + 10 } } },
      everything: {},
    });
    expect(outline(elsewhere)).toEqual(outline(state));
    // With the one between them away, the lower one moves up and keeps its way back.
    expect(outline({ ...state, slugs: ["a", "c"] })).toEqual(["a", "  c"]);
  });

  it("drops a project next to a row at its edges and into it in the middle", () => {
    let state = everything(start("chief", "x", "y", "z"), "chief");
    state = apply(state, { slug: "z", from: "chief", to: "y" })!;
    const rows = topicProjectRows(arrangement(state));
    expect(outline(state)).toEqual(["chief", "  x", "  y", "    z"]);
    const drop = (key: string, y: number, canNest = true) => {
      const found = topicProjectDropAt({
        arrangement: arrangement(state),
        rows,
        heights: [40, 40, 40, 40],
        dragged: rows.find((row) => row.key === key)!,
        y,
        canNest,
      });
      return found && [found.where, found.rowKey, found.move.to, found.move.beside?.slug];
    };
    expect(drop("chief/x", 100)).toEqual(["inside", "chief/y", "y", undefined]);
    expect(drop("chief/x", 118)).toEqual(["after", "chief/y", "y", "z"]);
    expect(drop("chief/x", 82)).toEqual(["before", "chief/y", "chief", "y"]);
    expect(drop("chief/x", 2)).toEqual(["before", "chief", null, "chief"]);
    // Out of its project, not into one below itself.
    expect(drop("chief/y/z", 60)).toEqual(["inside", "chief/x", "x", undefined]);
    expect(drop("chief/y", 140)).toBeNull();
    // Without a machine that saves nesting only the order among its own is left.
    expect(drop("chief/x", 100, false)).toEqual(["after", "chief/y", "chief", "y"]);
    expect(drop("chief/x", 2, false)).toBeNull();
  });
});
