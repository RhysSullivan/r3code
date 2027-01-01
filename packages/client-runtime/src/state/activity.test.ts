import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WORK_DONE_PAGE_SIZE, type WorkDoneEntry } from "@t3tools/contracts/workDoneEntry";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { NO_TOPIC_PROJECT_NESTING } from "@t3tools/contracts/topicProject";
import type { TopicProject } from "../topicProjects.ts";
import { waitsForUser } from "../activity.ts";
import { newNotificationList, viewNotificationList } from "../notificationList.ts";
import { type ActivityList, createActivityAtoms } from "./activity.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const server = EnvironmentId.make("server");
const captain = ThreadId.make("captain");
const at = "2026-12-28T20:30:00.000Z";

const entry = {
  id: "w1",
  threadId: captain,
  items: [
    {
      item: {
        type: "dynamic_tool",
        id: "m1",
        toolName: "mcp__t3-code__message_user",
        status: "completed",
        output: { sentMessage: "The lamp is ready.", workDoneId: "w1" },
      },
    },
  ],
  createdAt: at,
  updatedAt: at,
} as unknown as WorkDoneEntry;

const copy = {
  slug: "home",
  name: "Home",
  coordinatorThreadId: captain,
  threadIds: [captain],
  workDone: { latestAt: at },
  activity: { snoozed: [], settledCount: 2 },
};
const project = {
  slug: "home",
  name: "Home",
  copies: [{ environmentId: server, project: copy }],
  primary: { environmentId: server, project: copy },
  assignedThreadIds: [captain],
} as unknown as TopicProject;

/** What machines have, and when the user was last in every chat. By default the one entry of one. */
const oneMachine = {
  projects: [project],
  workDone: (_environmentId: EnvironmentId): Atom.Atom<ReadonlyArray<WorkDoneEntry>> =>
    Atom.make([entry]),
  visitedAt: Atom.make<string | null>(null),
};

function setup(
  answer: () => unknown = () => AsyncResult.success({}),
  world: typeof oneMachine = oneMachine,
) {
  const registry = AtomRegistry.make();
  const lookedAt = Atom.make<string | null>(null).pipe(Atom.keepAlive);
  const run = vi.fn(async (command: string, _environmentId: EnvironmentId, _input: unknown) =>
    command === "seeWorkDone" ? AsyncResult.success({}) : answer(),
  );
  const notices: Array<{ readonly action: string; readonly undo: () => Promise<void> }> = [];
  const visit = vi.fn();
  const read: string[] = [];
  const atoms = createActivityAtoms({
    registry,
    projects: {
      topicProjectArrangementAtom: Atom.make({
        projects: world.projects,
        order: {},
        nesting: NO_TOPIC_PROJECT_NESTING,
      }),
      topicProjectWorkDoneAtom: ({
        environmentId,
        input,
      }: {
        environmentId: EnvironmentId;
        input: { list?: string; before?: string };
      }) => {
        read.push(input.list ?? "all");
        if (input.list === "settled") return Atom.make(AsyncResult.success({ entries: [] }));
        const start = Number(input.before ?? 0);
        const next = start + WORK_DONE_PAGE_SIZE;
        return Atom.map(world.workDone(environmentId), (entries) =>
          AsyncResult.success({
            entries: entries.slice(start, next),
            ...(next < entries.length ? { next: String(next) } : {}),
          }),
        );
      },
      topicProjectCommands: { changeActivity: "changeActivity", seeWorkDone: "seeWorkDone" },
      runTopicProjectCommand: run,
    } as never,
    groups: {
      agentGroupEnvironmentIdsAtom: Atom.make([]),
      groupMentionPageAtom: () => Atom.make(null),
      changeGroupMention: "changeGroupMention",
    } as never,
    chats: {
      chatNotificationEnvironmentIdsAtom: Atom.make([]),
      chatNotificationPageAtom: () => Atom.make(null),
      changeChatNotification: "changeChatNotification",
    } as never,
    threadsByIdAtom: Atom.make(new Map()),
    threadShellAtom: () =>
      Atom.map(world.visitedAt, (lastVisitedAt) => ({ lastVisitedAt }) as EnvironmentThreadShell),
    answersOnTheWayAtom: Atom.make([]),
    lookedAtAtom: lookedAt,
    visit,
    showUndoNotice: (notice) => notices.push(notice),
  });
  const stop = registry.mount(atoms.activityListAtom(false));
  return {
    ...atoms,
    registry,
    run,
    notices,
    visit,
    read,
    list: (): ActivityList => registry.get(atoms.activityListAtom(false)),
    [Symbol.dispose]: () => {
      stop();
      registry.dispose();
    },
  };
}
const onFailure = () => undefined;

it("lists what projects have for the user, and reads what is settled only when asked", () => {
  using test = setup();
  const list = test.list();
  expect(list.items.map(({ message }) => message.id)).toEqual([MessageId.make("m1")]);
  expect(list.settledCount).toBe(2);
  expect(list.hasNews).toBe(true);
  expect(test.read).toEqual(["active"]);
  test.registry.get(test.activityListAtom(true));
  expect(test.read).toEqual(["active", "settled"]);
});

it("tells the machine what the user has seen, and visits each chat once", () => {
  using test = setup();
  const list = test.list();
  test.seeActivity("");
  expect(test.run).not.toHaveBeenCalled();
  test.seeActivity(list.unseen);
  expect(test.run.mock.calls).toEqual([
    ["seeWorkDone", server, { slug: "home", payload: { seenAt: at } }],
  ]);
  test.visitActivity(list, [list.items[0]!, list.items[0]!], at);
  expect(test.visit.mock.calls).toEqual([[{ environmentId: server, threadId: captain }, at]]);
});

it("settles a message at once and takes that back when the user asks", async () => {
  using test = setup();
  const list = test.list();
  const wayBack = { stay: vi.fn(), undo: vi.fn(() => vi.fn()) };
  const change = test.changeActivity(
    list,
    list.items[0]!,
    { type: "settle" },
    {
      onFailure,
      wayBack,
    },
  );
  expect(test.list().items).toEqual([]);
  expect(await change).toBe(true);
  expect(wayBack.stay).not.toHaveBeenCalled();
  expect(test.notices.map(({ action }) => action)).toEqual(["SettledNotification"]);
  await test.notices[0]!.undo();
  expect(wayBack.undo).toHaveBeenCalledOnce();
  expect(test.list().items).toHaveLength(1);
});

it("says so when the machine refuses, and leaves the message where it was", async () => {
  using test = setup(() => AsyncResult.failure(Cause.fail("no")));
  const list = test.list();
  const failed = vi.fn();
  const wayBack = { stay: vi.fn(), undo: vi.fn(() => vi.fn()) };
  expect(
    await test.changeActivity(
      list,
      list.items[0]!,
      { type: "settle" },
      {
        onFailure: failed,
        wayBack,
      },
    ),
  ).toBe(false);
  expect(failed).toHaveBeenCalledOnce();
  expect(wayBack.stay).toHaveBeenCalledOnce();
  expect(test.notices).toEqual([]);
  expect(test.list().items).toHaveLength(1);
});

it("counts what waits for the user on every machine, however far down, until it is done", async () => {
  const laptop = EnvironmentId.make("laptop");
  const minute = (count: number) => `2026-12-28T20:${String(count).padStart(2, "0")}:00.000Z`;
  const sent = (id: string, updatedAt: string, waits = false): WorkDoneEntry => ({
    ...entry,
    id,
    updatedAt,
    ...(waits ? { needs: "reply" as const } : {}),
    items: entry.items.map(({ item, ...rest }) => ({
      ...rest,
      item: {
        ...item,
        id: `${id}-${updatedAt}`,
        output: { sentMessage: "Ready.", workDoneId: id },
      },
    })) as unknown as WorkDoneEntry["items"],
  });
  // Two of them wait: one near the top, one further down than the list reads at first.
  const waiting = new Set(["w1", "w22"]);
  const many = Array.from({ length: 24 }, (_, index) =>
    sent(`w${index}`, minute(50 - index), waiting.has(`w${index}`)),
  );
  const onServer = Atom.make<ReadonlyArray<WorkDoneEntry>>(many).pipe(Atom.keepAlive);
  const onLaptop = Atom.make<ReadonlyArray<WorkDoneEntry>>([]).pipe(Atom.keepAlive);
  const visitedAt = Atom.make<string | null>(null).pipe(Atom.keepAlive);
  const world = {
    projects: [server, laptop].map((environmentId) => {
      const own = { ...copy, slug: environmentId };
      const at = { environmentId, project: own };
      return {
        ...project,
        slug: environmentId,
        copies: [at],
        primary: at,
      } as unknown as TopicProject;
    }),
    workDone: (environmentId: EnvironmentId) => (environmentId === laptop ? onLaptop : onServer),
    visitedAt,
  };
  using test = setup(undefined, world);
  const count = (of = test) => {
    const list = of.list();
    const state = newNotificationList({ isVisible: true, openChatKey: null });
    return viewNotificationList(state, list, list.items, false).waitingCount;
  };
  // The one further down than the list has come stands on top of it with the other.
  expect(test.list().items).toHaveLength(16);
  expect(test.list().items.map(waitsForUser).lastIndexOf(true)).toBe(1);
  expect(count()).toBe(2);
  test.list().showMore();
  expect(test.list().items).toHaveLength(24);
  expect(count()).toBe(2);

  // Reading it answers nothing.
  test.registry.set(visitedAt, minute(55));
  expect(count()).toBe(2);
  // One on a second machine, and news there, which is not counted.
  test.registry.set(onLaptop, [sent("w1", minute(56), true), sent("w2", minute(57))]);
  expect(count()).toBe(3);
  // The app starts again, with only what the machines know.
  {
    using again = setup(undefined, world);
    again.registry.set(onLaptop, test.registry.get(onLaptop));
    expect(count(again)).toBe(3);
  }

  // Settled here, before its machine says so.
  const asked = test.list().items.find(waitsForUser)!;
  await test.changeActivity(test.list(), asked, { type: "settle" }, { onFailure });
  expect(count()).toBe(2);
  // Answered on another device: its row stays with the agent's answer, which is news.
  test.registry.set(onServer, [sent("w1", minute(58)), ...many.filter(({ id }) => id !== "w1")]);
  expect(count()).toBe(1);
});
