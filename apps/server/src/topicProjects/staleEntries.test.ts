import type { Responsibility } from "@t3tools/contracts/responsibility";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { evidenceOf, findStale, type HandlerFacts, staleCheckPrompt } from "./staleEntries.ts";

const now = DateTime.makeUnsafe("2026-11-17T12:00:00.000Z");
const ago = (minutes: number) => DateTime.formatIso(DateTime.subtract(now, { minutes }));
const entry = (fields: Partial<Responsibility> = {}): Responsibility => ({
  id: "r1",
  title: "Build a bird house",
  kind: "task",
  status: "in_progress",
  handlers: [{ type: "thread", threadId: ThreadId.make("worker"), title: "Worker" }],
  sources: [],
  history: [],
  createdAt: ago(600),
  updatedAt: ago(120),
  ...fields,
});
const worker = (fields: Partial<HandlerFacts> = {}): HandlerFacts => ({
  id: "worker",
  title: "Worker",
  isLive: false,
  endedAt: ago(60),
  report: "The roof is next.",
  isUnheard: false,
  ...fields,
});
const due = (fields: Partial<Responsibility>, handlers: ReadonlyArray<HandlerFacts>) =>
  findStale([{ entry: entry(fields), handlers, told: [] }], now).due.map(({ key }) => key);

describe("findStale", () => {
  it("finds work under way that nothing moves on", () => {
    expect(due({}, [worker()])).toEqual(["r1"]);
    expect(due({ handlers: [] }, [])).toEqual(["r1"]);
    expect(due({}, [worker({ isLive: true, endedAt: null })])).toEqual([]);
    expect(due({}, [worker(), worker({ id: "other", isLive: true })])).toEqual([]);
  });

  it("gives the captain time to act on a report or a change first", () => {
    expect(due({}, [worker({ endedAt: ago(10) })])).toEqual([]);
    expect(due({ updatedAt: ago(10) }, [worker()])).toEqual([]);
    // What is built waits for a release much longer than work under way should lie.
    expect(due({ status: "built" }, [worker()])).toEqual([]);
    expect(due({ status: "built", updatedAt: ago(500) }, [worker({ endedAt: ago(400) })])).toEqual([
      "r1",
    ]);
  });

  it("leaves alone what waits for the user or a date", () => {
    expect(due({ status: "not_started" }, [worker()])).toEqual([]);
    expect(due({ handlers: [{ type: "user" }] }, [worker({ id: null })])).toEqual([]);
    const snoozed = { until: DateTime.formatIso(DateTime.add(now, { days: 1 })), at: ago(90) };
    expect(due({ snoozed }, [worker()])).toEqual([]);
  });

  it("finds a report the captain never got, also behind a standing duty or beside other work", () => {
    const unheard = worker({ isUnheard: true });
    expect(due({ kind: "ongoing" }, [worker()])).toEqual([]);
    expect(due({ kind: "ongoing" }, [unheard])).toEqual([`r1/worker/${ago(60)}`]);
    expect(due({}, [unheard, worker({ id: "other", isLive: true })])).toEqual([
      `r1/worker/${ago(60)}`,
    ]);
  });

  it("keeps a stall known while it lasts, also when it was touched just now", () => {
    const touched = findStale(
      [{ entry: entry({ updatedAt: ago(1) }), handlers: [worker()], told: [] }],
      now,
    );
    expect([touched.due, [...touched.stalled]]).toEqual([[], ["r1"]]);
    const live = [worker({ isLive: true })];
    expect(findStale([{ entry: entry(), handlers: live, told: [] }], now).stalled.size).toBe(0);
  });
});

it("asks again only once something about a stall changed", () => {
  const [first] = findStale([{ entry: entry(), handlers: [worker()], told: [] }], now).due;
  const [later] = findStale(
    [{ entry: entry(), handlers: [worker({ endedAt: ago(45) })], told: [] }],
    now,
  ).due;
  expect(evidenceOf(first!)).not.toBe(evidenceOf(later!));
  const told = [{ at: ago(5), text: "The walls are up." }];
  const [news] = findStale([{ entry: entry(), handlers: [worker()], told }], now).due;
  expect(evidenceOf(first!)).not.toBe(evidenceOf(news!));
});

it("tells the model what runs, what is scheduled and when the server last changed", () => {
  const items = findStale(
    [
      {
        entry: entry({ note: "Ships with the beta." }),
        handlers: [worker()],
        told: [{ at: ago(30), text: "The walls are up." }],
      },
    ],
    now,
  ).due;
  const prompt = staleCheckPrompt({
    items,
    project: "Website",
    running: ["Build the shed"],
    schedules: [
      { title: "Release queue", nextRunAt: "2026-11-18T03:00:00.000Z" },
      { title: "Read the replies", nextRunAt: "2026-11-18T04:00:00.000Z", worker: "Inbox" },
    ],
    now,
    server: { version: "1.2.3", startedAt: DateTime.makeUnsafe("2026-11-17T11:52:00.000Z") },
  });
  for (const part of [
    "Website",
    "Build the shed",
    "Release queue",
    'wakes the thread "Inbox"',
    "Ships with the beta.",
    "The roof is next.",
    "The walls are up.",
    "1.2.3",
  ]) {
    expect(prompt).toContain(part);
  }
});
