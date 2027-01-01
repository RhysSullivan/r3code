// oxlint-disable effecttsgo/node-builtin-import -- the lookups are the ones the lease itself makes.
import * as NodeFSP from "node:fs/promises";

import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import {
  withGitCheckoutLease,
  withSharedTurnStartLeases,
  withTerminalLease,
  withTurnStartLease,
} from "./workspaceLease.ts";

const projectRoots = ["/lease-test/project", "/lease-test/project/a", "/lease-test/project/b"];

/** Work that says when it runs and goes on until it is told to end. */
const held = (events: Array<string>, name: string) =>
  Effect.gen(function* () {
    const running = yield* Deferred.make<void>();
    const end = yield* Deferred.make<void>();
    return {
      running: Deferred.await(running),
      isRunning: Deferred.isDone(running),
      end: Deferred.succeed(end, undefined),
      work: Effect.gen(function* () {
        events.push(name);
        yield* Deferred.succeed(running, undefined);
        yield* Deferred.await(end);
      }),
    };
  });
// Leases look folders up on disk before they queue. Far more lookups, one after the other, than
// all of them together make.
const settle = Effect.forEach(
  Array.from({ length: 200 }),
  () => Effect.promise(() => NodeFSP.realpath("/")),
  { discard: true },
);

it.live("turns in a project's own checkouts start side by side", () =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    const first = yield* held(events, "first");
    const second = yield* held(events, "second");
    const fibers = [
      yield* withSharedTurnStartLeases(projectRoots, first.work).pipe(Effect.forkChild),
      yield* withSharedTurnStartLeases([...projectRoots].reverse(), second.work).pipe(
        Effect.forkChild,
      ),
    ];
    yield* first.running;
    yield* second.running;
    yield* first.end;
    yield* second.end;
    yield* Effect.forEach(fibers, Fiber.join);
  }).pipe(Effect.timeout("10 seconds")),
);

it.live("a branch switch waits for running starts, and later starts wait for the switch", () =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    const running = yield* held(events, "running start");
    const change = yield* held(events, "switch");
    const later = yield* held(events, "later start");
    const fibers = [
      yield* withSharedTurnStartLeases(projectRoots, running.work).pipe(Effect.forkChild),
    ];
    yield* running.running;
    fibers.push(yield* withGitCheckoutLease(projectRoots[1]!, change.work).pipe(Effect.forkChild));
    yield* settle;
    fibers.push(yield* withSharedTurnStartLeases(projectRoots, later.work).pipe(Effect.forkChild));
    yield* settle;
    assert.deepEqual(events, ["running start"]);
    yield* running.end;
    yield* change.running;
    yield* settle;
    assert.deepEqual(events, ["running start", "switch"]);
    yield* change.end;
    yield* later.running;
    yield* later.end;
    yield* Effect.forEach(fibers, Fiber.join);
  }).pipe(Effect.timeout("10 seconds")),
);

it.live("a start in a worktree of its own shares it with no other start", () =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    const first = yield* held(events, "first");
    const second = yield* held(events, "second");
    const fibers = [
      yield* withTurnStartLease("/lease-test/worktree", first.work).pipe(Effect.forkChild),
    ];
    yield* first.running;
    fibers.push(
      yield* withTurnStartLease("/lease-test/worktree", second.work).pipe(Effect.forkChild),
    );
    yield* settle;
    assert.isFalse(yield* second.isRunning);
    yield* first.end;
    yield* second.running;
    yield* second.end;
    yield* Effect.forEach(fibers, Fiber.join);
  }).pipe(Effect.timeout("10 seconds")),
);

it.live("a start stopped while it waits leaves nothing behind", () =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    const terminal = yield* held(events, "terminal");
    const opened = yield* withTerminalLease(projectRoots[2]!, terminal.work).pipe(Effect.forkChild);
    yield* terminal.running;
    const stopped = yield* withSharedTurnStartLeases(
      projectRoots,
      Effect.sync(() => events.push("stopped start")),
    ).pipe(Effect.forkChild);
    yield* settle;
    yield* Fiber.interrupt(stopped);
    yield* terminal.end;
    yield* Fiber.join(opened);
    yield* withTurnStartLease(projectRoots[0]!, Effect.void);
    yield* withTurnStartLease(projectRoots[2]!, Effect.void);
    assert.deepEqual(events, ["terminal"]);
  }).pipe(Effect.timeout("10 seconds")),
);

it.live(
  "starts that end the moment they are let in neither block the folder nor mix with others",
  () =>
    Effect.gen(function* () {
      const root = projectRoots[1]!;
      const inside = new Set<string>();
      const mixed: Array<string> = [];
      const work = (name: string, use: string) =>
        Effect.sync(() => {
          for (const other of inside) if (other !== use) mixed.push(`${name} beside ${other}`);
        });
      const slow = (name: string, use: string) =>
        Effect.acquireUseRelease(
          Effect.sync(() => inside.add(use)),
          () =>
            Effect.andThen(
              work(name, use),
              Effect.promise(() => NodeFSP.realpath("/")),
            ),
          () => Effect.sync(() => inside.delete(use)),
        );
      const terminal = yield* held([], "terminal");
      const opened = yield* withTerminalLease(root, terminal.work).pipe(Effect.forkChild);
      yield* terminal.running;
      const queued = yield* Effect.forEach(Array.from({ length: 30 }), (_, index) => {
        const name = `${index}`;
        const lease =
          index % 5 === 4
            ? withGitCheckoutLease(root, slow(name, "switch"))
            : withSharedTurnStartLeases([root], work(name, "start"));
        return lease.pipe(Effect.forkChild);
      });
      yield* settle;
      // Some are stopped while they wait, a few of them just as the folder becomes free.
      yield* Effect.forEach([4, 7, 8, 13], (index) => Fiber.interrupt(queued[index]!));
      yield* terminal.end;
      yield* Effect.forEach([20, 24, 27], (index) => Fiber.interrupt(queued[index]!));
      yield* Fiber.join(opened);
      yield* Effect.forEach(queued, Fiber.await);
      assert.deepEqual(mixed, []);
      // Every kind gets in again, so nothing was left counted.
      yield* withTurnStartLease(root, Effect.void);
      yield* withGitCheckoutLease(root, Effect.void);
      yield* withSharedTurnStartLeases([root], Effect.void);
    }).pipe(Effect.timeout("20 seconds")),
);

it.live("starts behind a switch that is stopped join the ones that run", () =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    const running = yield* held(events, "running start");
    const next = yield* held(events, "next start");
    const first = yield* withSharedTurnStartLeases(projectRoots, running.work).pipe(
      Effect.forkChild,
    );
    yield* running.running;
    const change = yield* withGitCheckoutLease(projectRoots[2]!, Effect.void).pipe(
      Effect.forkChild,
    );
    yield* settle;
    const second = yield* withSharedTurnStartLeases(projectRoots, next.work).pipe(Effect.forkChild);
    yield* settle;
    assert.isFalse(yield* next.isRunning);
    yield* Fiber.interrupt(change);
    yield* next.running;
    yield* running.end;
    yield* next.end;
    yield* Fiber.join(first);
    yield* Fiber.join(second);
  }).pipe(Effect.timeout("10 seconds")),
);
