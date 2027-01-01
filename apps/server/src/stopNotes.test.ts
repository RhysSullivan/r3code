import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";

import { makeStopNotes } from "./stopNotes.ts";

const stopSignal = Effect.sync(() => void process.emit("SIGTERM"));

it.effect("notes are written at the stop signal, and only once", () =>
  Effect.gen(function* () {
    const written = yield* Ref.make(0);
    const finished = yield* Deferred.make<void>();
    const stopNotes = yield* makeStopNotes(
      Ref.update(written, (count) => count + 1).pipe(
        Effect.andThen(Effect.yieldNow),
        Effect.andThen(Deferred.succeed(finished, undefined)),
        Effect.asVoid,
      ),
    );

    yield* stopSignal;
    yield* Effect.yieldNow;
    assert.strictEqual(yield* Ref.get(written), 0, "a start that is cut off writes none");

    yield* stopNotes.arm;
    yield* stopSignal;
    // Nobody awaits the notes here: whatever closes first may still be busy.
    yield* Deferred.await(finished);
    yield* stopSignal;
    yield* stopNotes.notes;
    assert.strictEqual(yield* Ref.get(written), 1);
  }).pipe(Effect.scoped),
);

it.effect("the shutdown hears that notes failed, and writes them without a signal", () =>
  Effect.gen(function* () {
    const failing = yield* makeStopNotes(Effect.fail("no room"));
    yield* failing.arm;
    yield* stopSignal;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(failing.notes)));

    const written = yield* Ref.make(0);
    const unasked = yield* makeStopNotes(Ref.set(written, 1));
    yield* unasked.notes;
    assert.strictEqual(yield* Ref.get(written), 1);
  }).pipe(Effect.scoped),
);
