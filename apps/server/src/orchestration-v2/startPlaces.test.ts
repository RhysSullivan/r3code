import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { inStartPlace } from "./startPlaces.ts";

/** Starts that each take this long, and how many of them have begun and ended so far. */
const starts = (provider: string, howMany: number, takes: `${number} seconds`) =>
  Effect.gen(function* () {
    const seen = { begun: 0, ended: 0 };
    const start = Effect.gen(function* () {
      seen.begun++;
      yield* Effect.sleep(takes);
      seen.ended++;
    });
    const fibers = yield* Effect.forEach(Array.from({ length: howMany }), () =>
      inStartPlace(ProviderInstanceId.make(provider), (timed) => timed(start, () => true)).pipe(
        Effect.forkChild,
      ),
    );
    yield* TestClock.adjust("0 seconds");
    return { seen, fibers };
  });

// regression: when many threads resumed at once, quick Claude starts waited minutes for the
// places that Codex's slow ones held.
it.effect("one provider's slow starts do not hold up another's", () =>
  Effect.gen(function* () {
    const slow = yield* starts("slow", 60, "40 seconds");
    const quick = yield* starts("quick", 100, "1 seconds");
    yield* TestClock.adjust("9 seconds");
    assert.equal(quick.seen.ended, 100);
    assert.equal(slow.seen.ended, 0);
    yield* Effect.forEach([...slow.fibers, ...quick.fibers], Fiber.interrupt);
  }),
);

it.effect("the places grow while starts are quick, and shrink again when they get slow", () =>
  Effect.gen(function* () {
    const quick = yield* starts("changing", 300, "1 seconds");
    assert.equal(quick.seen.begun, 8);
    yield* TestClock.adjust("1 seconds");
    assert.equal(quick.seen.begun, 8 + 16);
    yield* TestClock.adjust("20 seconds");
    assert.equal(quick.seen.ended, 300);
    const slow = yield* starts("changing", 200, "30 seconds");
    assert.equal(slow.seen.begun, 16);
    yield* TestClock.adjust("30 seconds");
    assert.equal(slow.seen.begun, 16 + 8);
    yield* Effect.forEach([...quick.fibers, ...slow.fibers], Fiber.interrupt);
  }),
);

it.effect("a start stopped while it waits or runs gives its place back", () =>
  Effect.gen(function* () {
    const first = yield* starts("stopped", 20, "3 seconds");
    assert.equal(first.seen.begun, 8);
    yield* Effect.forEach(first.fibers, Fiber.interrupt);
    const later = yield* starts("stopped", 8, "3 seconds");
    assert.equal(later.seen.begun, 8);
    yield* TestClock.adjust("3 seconds");
    assert.equal(later.seen.ended, 8);
  }),
);

it.effect("starts that fail or have to line up again add no places", () =>
  Effect.gen(function* () {
    const provider = ProviderInstanceId.make("failing");
    let begun = 0;
    const start = Effect.suspend(() => {
      begun++;
      return Effect.sleep("1 seconds");
    });
    const fibers = yield* Effect.forEach(Array.from({ length: 40 }), (_, index) =>
      inStartPlace(provider, (timed) =>
        index % 2 === 0
          ? timed(start, () => false)
          : timed(Effect.andThen(start, Effect.fail("no")), () => true),
      ).pipe(Effect.ignore, Effect.forkChild),
    );
    yield* TestClock.adjust("0 seconds");
    assert.equal(begun, 8);
    yield* TestClock.adjust("1 seconds");
    assert.equal(begun, 16);
    yield* Effect.forEach(fibers, Fiber.interrupt);
  }),
);
