import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { startIdleThreadPageSaver, threadsThatWentIdle } from "./idleThreadPages.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const environmentId = EnvironmentId.make("environment-1");
const now = "2026-06-01T01:00:00.000Z";

function thread(
  id: string,
  state: "working" | "idle",
  options: {
    readonly run?: string;
    readonly status?: "running" | "waiting";
    readonly hasPendingApprovals?: boolean;
    readonly settled?: boolean;
    readonly snoozedUntil?: string;
  } = {},
) {
  const working = state === "working";
  const runId = RunId.make(options.run ?? "run-1");
  return {
    id: ThreadId.make(id),
    environmentId,
    hasActionableProposedPlan: false,
    hasPendingApprovals: options.hasPendingApprovals ?? false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    settledOverride: options.settled ? ("settled" as const) : null,
    snoozedUntil: options.snoozedUntil ?? null,
    latestRun: {
      runId,
      status: options.status ?? (working ? ("running" as const) : ("completed" as const)),
      requestedAt: null,
      startedAt: null,
      completedAt: working ? null : "2026-06-01T00:30:00.000Z",
      assistantMessageId: null,
    },
    runtime: {
      status: working ? ("running" as const) : ("completed" as const),
      activeRunId: working ? runId : null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-06-01T00:00:00.000Z",
    },
  };
}

const ids = (result: ReturnType<typeof threadsThatWentIdle>) =>
  result.idle.map((ref) => ref.threadId);

describe("threadsThatWentIdle", () => {
  it("returns a thread that stopped working or appeared since its environment was first listed", () => {
    const first = threadsThatWentIdle(
      new Map(),
      [thread("a", "working"), thread("b", "idle")],
      now,
    );
    expect(ids(first)).toEqual([]);

    const second = threadsThatWentIdle(
      first.seen,
      [thread("a", "idle"), thread("b", "idle"), thread("new", "idle")],
      now,
    );
    expect(ids(second)).toEqual(["a", "new"]);

    expect(ids(threadsThatWentIdle(second.seen, [thread("a", "idle")], now))).toEqual([]);
  });

  it("returns a thread that finished while it was off the list, and only then", () => {
    const rows = [thread("a", "working"), thread("b", "idle")];
    const first = threadsThatWentIdle(new Map(), rows, now);
    const away = threadsThatWentIdle(first.seen, [], now);
    const back = [thread("a", "idle"), thread("b", "idle")];
    expect(ids(threadsThatWentIdle(away.seen, back, now))).toEqual(["a"]);
  });

  it("waits for the run to finish while a guest request is pending", () => {
    const first = threadsThatWentIdle(new Map(), [thread("a", "working")], now);
    const waiting = threadsThatWentIdle(
      first.seen,
      [{ ...thread("a", "working"), pendingGuestMessageCount: 1 }],
      now,
    );
    expect(ids(waiting)).toEqual([]);
    expect(ids(threadsThatWentIdle(waiting.seen, [thread("a", "idle")], now))).toEqual(["a"]);
  });

  it("returns an idle thread whose run changed between updates", () => {
    const first = threadsThatWentIdle(new Map(), [thread("a", "idle", { run: "run-1" })], now);
    expect(
      ids(threadsThatWentIdle(first.seen, [thread("a", "idle", { run: "run-2" })], now)),
    ).toEqual(["a"]);
  });

  it("skips settled and snoozed threads", () => {
    const first = threadsThatWentIdle(
      new Map(),
      [thread("settled", "working"), thread("snoozed", "working"), thread("listed", "working")],
      now,
    );
    const second = threadsThatWentIdle(
      first.seen,
      [
        thread("settled", "idle", { settled: true }),
        thread("snoozed", "idle", { snoozedUntil: "2026-06-02T00:00:00.000Z" }),
        thread("listed", "idle"),
      ],
      now,
    );
    expect(ids(second)).toEqual(["listed"]);
  });

  it("returns a paused thread once its run finishes between updates", () => {
    const paused = threadsThatWentIdle(
      new Map(),
      [thread("a", "working", { hasPendingApprovals: true })],
      now,
    );
    const stillPaused = threadsThatWentIdle(
      paused.seen,
      [thread("a", "working", { hasPendingApprovals: true, status: "waiting" })],
      now,
    );
    expect(ids(stillPaused)).toEqual([]);
    expect(ids(threadsThatWentIdle(stillPaused.seen, [thread("a", "idle")], now))).toEqual(["a"]);
  });
});

describe("startIdleThreadPageSaver", () => {
  it("saves each finished thread once while rows keep their object, move and leave the list", () => {
    const row = (...args: Parameters<typeof thread>) =>
      thread(...args) as unknown as EnvironmentThreadShell;
    const registry = AtomRegistry.make();
    const [a, b, c] = [row("a", "working"), row("b", "working"), row("c", "idle")];
    const threadsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([a, b, c]);
    const saved: string[] = [];
    const stop = startIdleThreadPageSaver({
      registry,
      threadsAtom,
      save: (ref) => saved.push(ref.threadId),
    });

    const finishedB = row("b", "idle");
    registry.set(threadsAtom, [a, finishedB, c]);
    expect(saved).toEqual(["b"]);

    registry.set(threadsAtom, [finishedB, c]);
    registry.set(threadsAtom, [c, finishedB]);
    expect(saved).toEqual(["b"]);

    registry.set(threadsAtom, [c, finishedB, row("a", "idle")]);
    expect(saved).toEqual(["b", "a"]);
    stop();
    registry.dispose();
  });

  it("saves a thread that keeps finishing at most every five minutes, and its last page", () => {
    vi.useFakeTimers();
    const registry = AtomRegistry.make();
    const show = (state: "working" | "idle", run: string) =>
      registry.set(threadsAtom, [thread("a", state, { run }) as unknown as EnvironmentThreadShell]);
    const threadsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
    let saved = 0;
    const stop = startIdleThreadPageSaver({ registry, threadsAtom, save: () => (saved += 1) });

    show("working", "run-0");
    for (let minute = 0; minute < 4; minute += 1) {
      show("idle", `run-${minute}`);
      show("working", `run-${minute + 1}`);
      vi.advanceTimersByTime(60_000);
    }
    expect(saved).toBe(1);
    show("idle", "run-4");
    expect(saved).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(saved).toBe(2);

    // At work when the wait ends: its finish saves it.
    show("idle", "run-5");
    show("working", "run-6");
    vi.advanceTimersByTime(5 * 60_000);
    expect(saved).toBe(2);
    show("idle", "run-6");
    expect(saved).toBe(3);

    // Nothing new since: nothing to save.
    vi.advanceTimersByTime(60 * 60_000);
    expect(saved).toBe(3);
    show("idle", "run-7");
    show("idle", "run-8");
    stop();
    vi.advanceTimersByTime(60 * 60_000);
    expect(saved).toBe(4);
    registry.dispose();
    vi.useRealTimers();
  });
});
