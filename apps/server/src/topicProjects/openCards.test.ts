import { expect, it } from "@effect/vitest";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { questionWakeId } from "../orchestration-v2/workerQuestion.ts";
import * as Workflows from "../workflows/Workflows.ts";
import type { CardState } from "./chatNotifications.ts";
import { readOpenCards } from "./openCards.ts";
import { addMessage, announce, NO_WORK_DONE, type WorkDoneState } from "./workDone.ts";

const time = (minute: number, second = 0) => Date.UTC(2026, 11, 29, 18, minute, second);
const at = (minute: number, second = 0) =>
  DateTime.formatIso(DateTime.makeUnsafe(time(minute, second)));
const instant = (minute: number) => DateTime.makeUnsafe(time(minute));

type Request = NonNullable<OrchestrationV2ThreadShell["pendingRuntimeRequest"]>;
const shell = (id: string, fields: Partial<OrchestrationV2ThreadShell> = {}) =>
  ({
    id: ThreadId.make(id),
    title: id,
    status: "idle",
    activityRunStatus: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    delegatedFrom: null,
    pendingRuntimeRequest: null,
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunCompletedAt: null,
    lastVisitedAt: null,
    archivedAt: null,
    deletedAt: null,
    updatedAt: instant(0),
    ...fields,
  }) as unknown as OrchestrationV2ThreadShell;
const worksFor = (parent: string) => ({
  lineage: {
    rootThreadId: ThreadId.make(parent),
    parentThreadId: ThreadId.make(parent),
    relationshipToParent: "subagent" as const,
  },
});
const asks = (fields: Partial<Request> = {}, minute = 10): Request => ({
  id: RuntimeRequestId.make("card"),
  kind: "user_input",
  createdAt: instant(minute),
  blocking: true,
  ...fields,
});

/** The turns that brought the worker's question to a chat, by when each ended. */
type Wakes = Readonly<Record<string, DateTime.Utc | "withdrawn" | null>>;
const project = {
  coordinatorThreadId: ThreadId.make("captain"),
  threadIds: [ThreadId.make("chat")],
};
const read = (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  now: string,
  states: ReadonlyArray<CardState>,
  sent: WorkDoneState = NO_WORK_DONE,
  wakes: Wakes = {},
) =>
  readOpenCards(
    {
      getShellSnapshot: ({ threadIds, unsettledOnly } = {}) =>
        Effect.succeed({
          threads: shells.filter(({ id, settledOverride }) =>
            threadIds === undefined
              ? unsettledOnly !== true || settledOverride !== "settled"
              : threadIds.includes(id),
          ),
        } as never),
      getThreadRecords: (threadId, sections, options) => {
        const wakeId = questionWakeId(threadId, RuntimeRequestId.make("card"));
        if ((sections as ReadonlyArray<string>).includes("turnItems"))
          return Effect.die("An alert needs no words");
        expect(options).toEqual({ messageIds: [wakeId], runForMessageId: wakeId });
        const completedAt = wakes[threadId];
        return Effect.succeed(
          (completedAt === undefined
            ? { messages: [], runs: [] }
            : {
                messages: [{ id: wakeId }],
                runs: [
                  completedAt === "withdrawn"
                    ? { status: "cancelled", startedAt: null, completedAt: instant(11) }
                    : { status: "completed", startedAt: instant(11), completedAt },
                ],
              }) as never,
        );
      },
    },
    Workflows.disabled,
    { states, sent: [sent], projects: [project], now, withText: false },
  );

/** The ids of all that waited at the last look, for the user or for an agent. */
let known: ReadonlyArray<string> = [];

/** What waits for the user at a time, by chat, and when to look again. */
const open = (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  now: string,
  sent: WorkDoneState = NO_WORK_DONE,
  states: ReadonlyArray<CardState> = [],
  wakes?: Wakes,
) =>
  read(shells, now, states, sent, wakes).pipe(
    Effect.tap(({ pending }) => Effect.sync(() => void (known = [...pending]))),
    Effect.map(({ cards, waits, nextAt }) => ({
      open: [...cards, ...waits].map(({ threadId, kind }) => `${threadId}: ${kind}`),
      nextAt,
    })),
  );

const ask = (shells: ReadonlyArray<OrchestrationV2ThreadShell>, now: string, wakes?: Wakes) =>
  open(shells, now, NO_WORK_DONE, [], wakes);
const working = { activityRunStatus: "running" as const };
const worker = shell("worker", {
  ...worksFor("captain"),
  ...working,
  pendingRuntimeRequest: asks(),
});
const isUsers = { open: ["worker: question"], nextAt: undefined };

it.effect("a worker's question is its caller's, until that one leaves it open", () =>
  Effect.gen(function* () {
    const captain = shell("captain", working);

    // However long the caller's turn takes to get to it, up to an hour.
    expect(yield* ask([captain, worker], at(50), { captain: null })).toEqual({
      open: [],
      nextAt: at(70),
    });
    // What the user does with its row counts, whether or not it shows right now.
    expect(known).toEqual(["card"]);
    expect(yield* ask([captain, worker], at(70), { captain: null })).toEqual(isUsers);
    // Its turn is over and the question still there: only the user can answer it.
    const wakes = { captain: instant(12) };
    expect(yield* ask([shell("captain"), worker], at(12), wakes)).toEqual(isUsers);
    // It does not go away again because its caller does something else, or its own turn ends.
    expect(yield* ask([captain, worker], at(30), wakes)).toEqual(isUsers);
    const waits = shell("worker", { ...worker, activityRunStatus: null });
    expect(yield* ask([captain, waits], at(30), wakes)).toEqual(isUsers);
    // Anyone's answer takes it away.
    expect(yield* ask([captain, shell("worker", worksFor("captain"))], at(30), wakes)).toEqual({
      open: [],
      nextAt: undefined,
    });
  }),
);

it.effect("a question its caller was not told of waits for the turn that asked for the work", () =>
  Effect.gen(function* () {
    const started = { latestRunRequestedAt: instant(1) };
    const inTurn = shell("captain", { ...working, ...started });
    expect(yield* ask([inTurn, worker], at(40))).toEqual({ open: [], nextAt: at(70) });
    // It hears of it right after, which may take a moment.
    const after = shell("captain", { ...started, latestRunCompletedAt: instant(41) });
    expect(yield* ask([after, worker], at(45))).toEqual({ open: [], nextAt: at(46) });
    expect(yield* ask([after, worker], at(46))).toEqual(isUsers);
    // Whoever wrote to the worker last is the one it asks.
    const answersUser = shell("worker", {
      ...worker,
      latestUserMessageAt: instant(9),
      latestUserAuthoredMessageAt: instant(9),
    });
    expect(yield* ask([inTurn, answersUser], at(10))).toEqual(isUsers);
  }),
);

it.effect("a question whose work was put away is over, however old", () =>
  Effect.gen(function* () {
    const settled = shell("captain", { settledOverride: "settled" });
    const rests = shell("worker", { ...worker, activityRunStatus: null });
    const nothing = { open: [], nextAt: undefined };
    expect(yield* ask([settled, rests], at(80), { captain: instant(12) })).toEqual(nothing);
    // While the worker goes on, its question is still one.
    expect(yield* ask([settled, worker], at(12), { captain: instant(12) })).toEqual(isUsers);
    // With nobody left to ask it is the user's, but not months later.
    expect(yield* ask([rests], at(10))).toEqual(isUsers);
    expect(yield* ask([rests], at(8 * 24 * 60))).toEqual(nothing);
  }),
);

it.effect("the project's captain stands in for a caller that is gone", () =>
  Effect.gen(function* () {
    const orphan = shell("worker", { ...worker, ...worksFor("chat") });
    const gone = shell("chat", { archivedAt: instant(9) });
    const captain = shell("captain");
    expect(yield* ask([gone, captain, orphan], at(13), { captain: null })).toEqual({
      open: [],
      nextAt: at(70),
    });
    const left = { captain: instant(14) };
    expect(yield* ask([gone, captain, orphan], at(14), left)).toEqual(isUsers);
    // What the one that is gone had passed on stays the user's.
    expect(yield* ask([gone, captain, orphan], at(14), { chat: instant(12) })).toEqual(isUsers);
    // Of a worker that rests, what none of them took up does not turn up weeks later.
    const rests = shell("worker", { ...orphan, activityRunStatus: null });
    for (const wakes of [{}, { captain: "withdrawn" as const }]) {
      expect(yield* ask([gone, captain, rests], at(8 * 24 * 60), wakes)).toEqual({
        open: [],
        nextAt: undefined,
      });
    }
  }),
);

it.effect("a question for a captain on another machine goes to the user after an hour", () =>
  Effect.gen(function* () {
    const linked = shell("linked", {
      ...working,
      pendingRuntimeRequest: asks(),
      delegatedFrom: {
        environmentId: EnvironmentId.make("there"),
        threadId: ThreadId.make("captain-there"),
        title: "Captain",
      },
    });
    expect(yield* open([linked], at(69))).toEqual({ open: [], nextAt: at(70) });
    expect(yield* open([linked], at(70))).toEqual({
      open: ["linked: question"],
      nextAt: undefined,
    });
    // With its turn finished the captain has its report instead. A restart leaves none.
    const rests = { ...linked, activityRunStatus: null };
    const done = shell("linked", { ...rests, status: "completed" });
    expect(yield* open([done], at(70))).toEqual({ open: [], nextAt: undefined });
    const cut = shell("linked", { ...rests, status: "cancelled" });
    expect(yield* open([cut], at(70))).toMatchObject({ open: ["linked: question"] });
  }),
);

it.effect(
  "what only the user can answer waits for them at once, whoever its thread works for",
  () =>
    Effect.gen(function* () {
      const threads = [
        shell("captain", { activityRunStatus: "running" }),
        shell("approves", {
          ...worksFor("captain"),
          pendingRuntimeRequest: asks({ kind: "command" }),
        }),
        shell("signs-in", {
          ...worksFor("captain"),
          pendingRuntimeRequest: asks({ userOnly: true }),
        }),
        shell("own", { pendingRuntimeRequest: asks() }),
        shell("archived", { pendingRuntimeRequest: asks(), archivedAt: instant(11) }),
      ];
      expect(yield* open(threads, at(10))).toEqual({
        open: ["approves: approval", "signs-in: sign-in", "own: question"],
        nextAt: undefined,
      });
    }),
);

it.effect("what waits for the user without a card is there too, once", () =>
  Effect.gen(function* () {
    const waiting = {
      pendingBackgroundTasks: [
        {
          kind: "command",
          taskId: "login",
          description: "Sign in to the shop",
          awaited: true,
          needsUserAction: true,
          needsUserActionAt: at(5),
        },
        { kind: "command", taskId: "server" },
      ],
    } as unknown as Partial<OrchestrationV2ThreadShell>;
    const denied = {
      latestRunPermissionDenied: true,
      latestRunId: "run" as OrchestrationV2ThreadShell["latestRunId"],
      latestRunCompletedAt: instant(6),
    };
    const threads = [
      shell("captain"),
      shell("shop", { ...worksFor("captain"), ...waiting, title: "Store launch" }),
      shell("denied", denied),
      // They were there since, or its captain deals with it.
      shell("seen", { ...denied, lastVisitedAt: instant(7) }),
      shell("worker", { ...denied, ...worksFor("captain") }),
      shell("builds", { pendingBackgroundTasks: waiting.pendingBackgroundTasks!.slice(1) }),
    ];
    const all = { open: ["shop: action", "denied: blocked"], nextAt: undefined };
    expect(yield* open(threads, at(10))).toEqual(all);

    // The captain gets to say it first, in its own words.
    expect(yield* open(threads, at(9))).toEqual({ open: ["denied: blocked"], nextAt: at(10) });

    // Once it told them what to do, one row is enough.
    const told = (title: string) => {
      const { state, id } = announce(
        NO_WORK_DONE,
        {
          threadId: ThreadId.make("captain"),
          text: title,
          title,
          isInProgress: false,
          waits: true,
        },
        at(6),
      )!;
      return addMessage(state, id, {
        itemId: "said" as Parameters<typeof addMessage>[2]["itemId"],
        runId: null,
        type: "news",
        at: at(6),
      });
    };
    const said = told("Sign in to the shop on your Mac");
    expect(yield* open(threads, at(10), said)).toEqual({ ...all, open: ["denied: blocked"] });
    // What they did with the row is kept until it shows again.
    expect(known).toContain(`action:shop:login:${at(5)}`);
    // Whatever else it asks them hides nothing.
    for (const other of ["Which day suits you?", "Which date for the store launch?"]) {
      expect(yield* open(threads, at(10), told(other))).toEqual(all);
    }
    // Nor does one they put away.
    for (const away of [{ settledAt: at(8) }, { snoozed: { until: at(40), at: at(8) } }]) {
      const gone = { ...said, entries: said.entries.map((entry) => ({ ...entry, ...away })) };
      expect(yield* open(threads, at(10), gone)).toEqual(all);
    }
  }),
);

it.effect("each thing to do has its own row, whatever else the chat has for the user", () =>
  Effect.gen(function* () {
    const task = (taskId: string, description: string) => ({
      kind: "command",
      taskId,
      description,
      needsUserAction: true,
      // Two that one call names start at the same moment.
      needsUserActionAt: at(5),
    });
    const trip = shell("trip", {
      pendingRuntimeRequest: asks(),
      latestRunPermissionDenied: true,
      latestRunId: "run" as OrchestrationV2ThreadShell["latestRunId"],
      latestRunCompletedAt: instant(6),
      pendingBackgroundTasks: [
        task("bank", "Sign in to the bank"),
        task("visa", "Pick up the visa"),
      ] as unknown as OrchestrationV2ThreadShell["pendingBackgroundTasks"],
    });
    const both = ["trip: question", "trip: action", "trip: action"];
    expect(yield* open([trip], at(10))).toMatchObject({ open: both });
    const rows = [`action:trip:bank:${at(5)}`, `action:trip:visa:${at(5)}`];
    expect(known).toEqual(["card", ...rows, "blocked:trip:run"]);

    // A row about one of them hides that one alone, and none before the user can see it.
    const { state, id } = announce(
      NO_WORK_DONE,
      {
        threadId: trip.id,
        text: "Can you sign in to the bank account?",
        title: "Can you sign in to the bank account?",
        isInProgress: false,
        waits: true,
      },
      at(6),
    )!;
    expect(yield* open([trip], at(10), state)).toMatchObject({ open: both });
    const seen = addMessage(state, id, {
      itemId: "said" as Parameters<typeof addMessage>[2]["itemId"],
      runId: null,
      type: "news",
      at: at(6),
    });
    const accounts = [
      task("bank", "Sign in to the bank account"),
      task("shop", "Sign in to the shop account"),
    ];
    const signIns = {
      ...trip,
      pendingBackgroundTasks: accounts as unknown as typeof trip.pendingBackgroundTasks,
    };
    const { waits: others } = yield* read([signIns], at(10), [], seen);
    expect(others.map(({ text }) => text)).toEqual(["Sign in to the shop account"]);
    // The one it is about can be over. A short name, or none, is not taken for another.
    for (const text of ["Sign in to the X account", "Sign in to the account"]) {
      const last = [task("last", text)] as unknown as typeof trip.pendingBackgroundTasks;
      const { waits } = yield* read([{ ...trip, pendingBackgroundTasks: last }], at(10), [], seen);
      expect(waits.map((wait) => wait.text)).toEqual([text]);
    }

    // Done with one, the other stands as it was.
    const [bank] = trip.pendingBackgroundTasks!;
    const left = { ...trip, pendingBackgroundTasks: trip.pendingBackgroundTasks!.slice(1) };
    const settled = [{ requestId: RuntimeRequestId.make(rows[0]!), settledAt: at(11) }];
    const { waits } = yield* read([left], at(12), settled);
    expect(waits).toMatchObject([{ requestId: rows[1], text: "Pick up the visa" }]);
    expect(waits[0]).not.toHaveProperty("settledAt");
    expect(bank?.taskId).toBe("bank");

    // Once all of its other rows are put away, the chat still says that it was stopped.
    const away = ["card", ...rows].map((id) => ({
      requestId: RuntimeRequestId.make(id),
      snoozed: { until: at(40), at: at(11) },
    }));
    expect(yield* open([trip], at(12), NO_WORK_DONE, away)).toMatchObject({
      open: [...both, "trip: blocked"],
    });
  }),
);
