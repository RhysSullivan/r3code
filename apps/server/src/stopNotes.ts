import * as Effect from "effect/Effect";

/** In `<base dir>/runtime`. Written anew when a service has noted what its next start needs. */
export const SERVICE_NOTED_MARKER_FILE = ".service-noted";

/**
 * Runs `write` once: as soon as the process is told to stop, or at the latest when the shutdown
 * awaits `notes`. Whatever closes before that can take longer than the five seconds a service has.
 * A signal counts only after `arm`, so a start that is cut off never writes notes of its own.
 */
export const makeStopNotes = Effect.fn("makeStopNotes")(function* <E, R>(
  write: Effect.Effect<void, E, R>,
) {
  const notes = yield* Effect.cached(write);
  const run = Effect.runForkWith(yield* Effect.context<R>());
  let armed = false;
  const onSignal = () => {
    // Whoever awaits the notes hears of a failure.
    if (armed) run(Effect.ignoreCause(notes));
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.on("SIGTERM", onSignal);
    }),
    () =>
      Effect.sync(() => {
        process.off("SIGTERM", onSignal);
      }),
  );
  return {
    arm: Effect.sync(() => {
      armed = true;
    }),
    notes,
  } as const;
});
