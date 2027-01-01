import {
  EnvironmentId,
  MessageId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { Responsibility, ResponsibilitySummary } from "@t3tools/contracts/responsibility";
import { mSource } from "gt-i18n";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  responsibilityNeighbors,
  responsibilityPanel,
  responsibilityDraft,
  responsibilityLine,
  responsibilityPanelTitle,
  type ResponsibilityReach,
  responsibilityScope,
  responsibilityTarget,
  type ResponsibilityView,
  viewResponsibilities,
} from "./responsibilities.ts";
import type { ThreadSubagentOverviewRow } from "./state/threadSubagents.ts";
import type { TopicProject } from "./topicProjects.ts";

const environmentId = EnvironmentId.make("server");
const entry = (id: string, fields: Partial<ResponsibilitySummary> = {}): ResponsibilitySummary => ({
  id,
  title: id,
  kind: "task",
  status: "in_progress",
  handlers: [],
  updatedAt: "2026-12-28T10:00:00.000Z",
  ...fields,
});
const thread = (id: string) => ({
  type: "thread" as const,
  threadId: ThreadId.make(id),
  title: id,
});
const NOW = "2026-12-28T12:00:00.000Z";
const live = () => ({ environmentId, now: NOW, shell: () => null });

describe("viewResponsibilities", () => {
  it("puts what the captain missed first, and all else in the user's order", () => {
    const views = viewResponsibilities(
      [entry("r1", { status: "built" }), entry("r2", { status: "not_picked_up" }), entry("r3")],
      live(),
    );
    expect(views.map(({ entry }) => entry.id)).toEqual(["r2", "r1", "r3"]);
  });

  it("keeps an entry the user put off out of the way until its time", () => {
    const snoozed = { until: "2026-12-28T19:30:00.000Z", at: "2026-12-28T11:00:00.000Z" };
    const show = (now: string) =>
      viewResponsibilities([entry("r1", { snoozed })], { ...live(), now })[0];
    expect(show(NOW)).toMatchObject({ status: "not_started", snoozedUntil: snoozed.until });
    expect(show(snoozed.until)).toMatchObject({ status: "in_progress", snoozedUntil: null });
  });
});

describe("responsibilityPanel", () => {
  const project = (key: string) => ({
    key,
    name: key,
    slug: key,
    chatRef: { environmentId, threadId: ThreadId.make(`${key}-chat`) },
  });
  const captain = ThreadId.make("captain");
  const row = (id: string, fields: Partial<ThreadSubagentOverviewRow> = {}) =>
    ({
      key: id,
      depth: 0,
      parentThreadId: captain,
      childThreadId: ThreadId.make(id),
      subagent: null,
      rawSubagent: null,
      childShell: { title: `Thread ${id}` },
      status: "running",
      active: true,
      startedAt: null,
      completedAt: null,
      updatedAt: null,
      ...fields,
    }) as ThreadSubagentOverviewRow;
  const over = (minute: number) => ({
    status: "completed" as const,
    active: false,
    completedAt: DateTime.makeUnsafe(Date.UTC(2026, 11, 28, 10, minute)),
  });
  const panel = (input: {
    readonly entries?: ReadonlyArray<ResponsibilitySummary>;
    readonly rows?: ReadonlyArray<ThreadSubagentOverviewRow>;
    readonly query?: string;
  }) => {
    const { items, inProgress } = responsibilityPanel({
      sources: [
        {
          project: project("home"),
          entries: input.entries ?? [],
          rows: input.rows ?? [],
          live: live(),
        },
      ],
      query: input.query ?? "",
    });
    return { inProgress, list: items.map((item) => item.key.replace(/^home:/u, "")) };
  };

  it("orders entries by what matters and keeps a loose working thread in sight", () => {
    const { inProgress, list } = panel({
      entries: [
        entry("r1", { status: "done", updatedAt: "2026-12-28T09:00:00.000Z" }),
        entry("r2", { kind: "recurring" }),
        entry("r3", { status: "built" }),
        entry("r4", { handlers: [thread("named")] }),
        entry("r5", { status: "not_picked_up" }),
        entry("r6", { status: "dropped", updatedAt: "2026-12-28T11:00:00.000Z" }),
        entry("r7", { status: "not_started" }),
      ],
      rows: [
        row("named"),
        row("reviewer", { parentThreadId: ThreadId.make("named"), depth: 1 }),
        row("loose"),
        row("old", over(1)),
      ],
    });
    expect(list).toEqual([
      "section:inProgress",
      "r5",
      "r4",
      "section:later",
      "r3",
      "r7",
      "section:standing",
      "r2",
      "section:threads",
      "thread:loose",
      "section:finished",
      "r6",
      "r1",
    ]);
    expect(inProgress).toBe(1);
  });

  it("shows a thread again once only a finished entry names it", () => {
    const { list } = panel({
      entries: [entry("r1", { status: "done", handlers: [thread("busy")] })],
      rows: [row("busy")],
    });
    expect(list).toContain("thread:busy");
  });

  it("lists every thread of a project without entries, the newest finished first", () => {
    expect(
      panel({
        rows: [
          row("a", over(1)),
          row("b"),
          row("c", over(3)),
          row("d", { ...over(2), status: "failed" }),
        ],
      }),
    ).toEqual({
      inProgress: 1,
      list: [
        "section:inProgress",
        "thread:b",
        "section:finished",
        "thread:c",
        "thread:d",
        "thread:a",
      ],
    });
  });

  it("finds entries and any thread, without changing what the title counts", () => {
    const { inProgress, list } = panel({
      entries: [entry("r1", { title: "Fix the login" }), entry("r2", { title: "Logo" })],
      rows: [row("login helper", over(1)), row("other", over(2))],
      query: "LOGIN",
    });
    expect(list).toEqual(["section:inProgress", "r1", "section:threads", "thread:login helper"]);
    expect(inProgress).toBe(2);
  });

  it("offers moves only between entries that can trade places", () => {
    const source = (key: string, entries: ReadonlyArray<ResponsibilitySummary>) => ({
      project: project(key),
      entries,
      rows: [],
      live: live(),
    });
    const { items } = responsibilityPanel({
      sources: [
        source("home", [entry("r1"), entry("r2", { status: "built" }), entry("r3")]),
        source("other", [entry("r1")]),
      ],
      query: "",
    });
    expect(items.map(({ key }) => key)).toEqual([
      "section:inProgress",
      "home:r1",
      "home:r3",
      "other:r1",
      "section:later",
      "home:r2",
    ]);
    expect(responsibilityNeighbors(items, "home:r2")).toEqual({ up: null, down: null });
    expect(responsibilityNeighbors(items, "home:r1")).toEqual({ up: null, down: "r3" });
    expect(responsibilityNeighbors(items, "home:r3")).toEqual({ up: "r1", down: null });
  });

  it("titles the panel by what goes on", () => {
    const title = (inProgress: number) => responsibilityPanelTitle({ inProgress }, mSource);
    expect([title(6), title(0)]).toEqual(["6 in progress", "Nothing in progress"]);
  });
});

describe("where a click on an entry leads", () => {
  const chatRef = { environmentId, threadId: ThreadId.make("chat") };
  const said = (status: Responsibility["status"]) => ({
    messageId: MessageId.make("said"),
    threadId: chatRef.threadId,
    text: "The bracket passed its check.",
    sentAt: "2026-12-28T10:05:00.000Z",
    status,
  });
  const request = {
    messageId: MessageId.make("request"),
    threadId: chatRef.threadId,
    text: "Please redesign\nthe bird house",
    sentAt: "2026-12-28T09:00:00.000Z",
  };
  const full = (fields: Partial<Responsibility>): Responsibility => ({
    ...entry("r1"),
    sources: [request],
    history: [],
    createdAt: "2026-12-28T09:00:00.000Z",
    ...fields,
  });
  const leadsTo = (
    fields: Partial<Responsibility>,
    input: {
      readonly threads?: Readonly<
        Record<string, { state: "asking" | "working" | "finished" | "failed"; at?: string }>
      >;
      readonly reach?: Partial<ResponsibilityReach>;
    } = {},
  ) => {
    const { threads = {} } = input;
    const item = full({ handlers: Object.keys(threads).map(thread), ...fields });
    const [seen] = viewResponsibilities([item], live());
    const view: ResponsibilityView<Responsibility> = {
      ...seen!,
      handlers: seen!.handlers.map((handler) => {
        const known = threads[handler.title ?? ""];
        return known === undefined
          ? handler
          : { ...handler, state: known.state, activeAt: known.at ?? "" };
      }),
    };
    const target = responsibilityTarget(view, {
      chatRef,
      canOpen: () => true,
      scheduleThread: () => null,
      ...input.reach,
    });
    const { place } = target;
    return {
      to:
        place.type === "message"
          ? place.messageId
          : place.type === "thread"
            ? place.threadRef.threadId
            : "the chat",
      answers: target.answers,
      fallback: target.isFallback,
      line: responsibilityLine(view, target, mSource).text,
    };
  };

  it("starts a message about an entry that has nothing to open", () => {
    expect(leadsTo({ status: "built", sources: [] })).toMatchObject({
      to: "the chat",
      line: "Built, not live yet · Write to the captain about this",
    });
    const opening = responsibilityDraft("", "Get “good” shears");
    expect(opening).toBe("“Get “good” shears”: ");
    expect(responsibilityDraft(opening, "Pick a colour")).toBe("“Pick a colour”: ");
    expect(responsibilityDraft(opening, null)).toBe("");
    const written = `${opening}did they arrive?`;
    expect(responsibilityDraft(written, "Pick a colour")).toBe(written);
    expect(responsibilityDraft(written, null)).toBe(written);
  });

  it("goes to the thread with a card before one at work", () => {
    const threads = { busy: { state: "working" }, asks: { state: "asking" } } as const;
    expect(leadsTo({ message: said("in_progress") }, { threads })).toEqual({
      to: "asks",
      answers: false,
      fallback: false,
      line: "asks",
    });
  });

  it("goes to the thread that worked last", () => {
    const threads = {
      older: { state: "working", at: "2026-12-28T10:00:00.000Z" },
      newer: { state: "working", at: "2026-12-28T11:00:00.000Z" },
      over: { state: "finished", at: "2026-12-28T12:00:00.000Z" },
    } as const;
    expect(leadsTo({ message: said("in_progress") }, { threads })).toMatchObject({
      to: "newer",
      answers: false,
      line: "newer",
    });
  });

  it("goes to the latest message about it when no thread works on it, else to the request", () => {
    expect(leadsTo({ message: said("in_progress") })).toMatchObject({
      to: "said",
      line: "Captain: The bracket passed its check.",
    });
    expect(leadsTo({ status: "not_started" })).toMatchObject({
      to: "request",
      line: "You: Please redesign the bird house",
    });
  });

  it("goes to the report of finished work, else to the thread that did it", () => {
    const threads = { bracket: { state: "finished" } } as const;
    expect(leadsTo({ status: "done", message: said("done") }, { threads }).to).toBe("said");
    expect(leadsTo({ status: "built", message: said("in_progress") }, { threads })).toMatchObject({
      to: "bracket",
      line: "Built, not live yet · bracket",
    });
  });

  it("goes to a schedule's latest run", () => {
    const recurring = {
      kind: "recurring",
      handlers: [
        {
          type: "schedule",
          scheduledTaskId: ScheduledTaskId.make("nightly"),
          title: "Scheduled task",
        },
      ],
      message: said("in_progress"),
    } as const;
    const runsIn = (id: string) => ({ reach: { scheduleThread: () => ThreadId.make(id) } });
    expect(leadsTo(recurring, runsIn("nightly")).to).toBe("nightly");
    // In the main chat, the run is what the captain said in it.
    expect(leadsTo(recurring, runsIn("chat")).to).toBe("said");
    expect(leadsTo(recurring).to).toBe("said");
  });

  it("takes the next best place when the first one is gone", () => {
    const threads = { away: { state: "working" } } as const;
    const message = said("in_progress");
    expect(leadsTo({ message }, { threads, reach: { canOpen: () => false } })).toMatchObject({
      to: "said",
      fallback: true,
    });
    expect(
      leadsTo({ message }, { reach: { missing: new Set([message.messageId]) } }),
    ).toMatchObject({ to: "request", fallback: true });
  });
});

describe("a panel over several projects", () => {
  const lists: Record<string, ReadonlyArray<ResponsibilitySummary>> = {
    chief: [
      entry("r1", { handlers: [thread("login")] }),
      entry("r2", { handlers: [thread("print")] }),
      entry("r3"),
    ],
    evergreen: [
      entry("r1", { handlers: [thread("login")] }),
      entry("r2", { alsoIn: ["letters", "harbor"] }),
    ],
    harbor: [entry("r1", { handlers: [thread("print")] })],
    letters: [entry("r1", { handlers: [thread("login")] })],
    shared: [entry("r1")],
  };
  const projects = Object.entries(lists).map(([slug, open]) => {
    const linkedTo = open.flatMap(({ alsoIn = [] }) => alsoIn);
    const copy = {
      environmentId,
      project: {
        slug,
        name: slug,
        coordinatorThreadId: ThreadId.make(slug),
        responsibilities: { open, closedCount: 0, ...(linkedTo.length === 0 ? {} : { linkedTo }) },
      },
    };
    return { slug, name: slug, primary: copy, copies: [copy] } as unknown as TopicProject;
  });
  const link = { key: "n", at: 1 };
  const arrangement = {
    projects,
    order: {},
    nesting: {
      links: { shared: { evergreen: link, harbor: { key: "n", at: 2 } } },
      everything: { chief: { on: true, at: 1 } },
    },
  };
  const panel = (slug: string, listed = projects) =>
    responsibilityPanel({
      sources: responsibilityScope({ ...arrangement, projects: listed }, slug, (project) => ({
        environmentId,
        threadId: ThreadId.make(project.slug),
      })).map(({ project, chatRef, over, onlyIn }) => ({
        project: { key: project.slug, name: project.name, slug: project.slug, chatRef },
        over,
        entries: lists[project.slug]!.filter(
          ({ alsoIn }) => onlyIn === null || alsoIn?.some((other) => onlyIn.has(other)),
        ),
        live: live(),
        rows: [],
      })),
      query: "",
    }).items.flatMap((item) => (item.type === "entry" ? [item.key] : []));

  it("lists each entry once, whichever ways lead to its project", () => {
    expect(panel("chief")).toEqual([
      "chief:r3",
      // Neither stands above the other, so both are requests of their own.
      "evergreen:r1",
      "evergreen:r2",
      "shared:r1",
      "harbor:r1",
      "letters:r1",
    ]);
    expect(panel("evergreen")).toEqual(["evergreen:r1", "evergreen:r2", "shared:r1"]);
    // Also under this one, and there with an entry of a project that is not.
    expect(panel("harbor")).toEqual(["harbor:r1", "shared:r1", "evergreen:r2"]);
    expect(panel("letters")).toEqual(["letters:r1", "evergreen:r2"]);
    // Without one of its parents it is still under the other.
    const rest = projects.filter(({ slug }) => slug !== "harbor");
    expect(panel("chief", rest).filter((key) => key === "shared:r1")).toHaveLength(1);
  });
});
