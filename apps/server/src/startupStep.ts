import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

/**
 * Says which parts of a start take long. Nobody reaches the server until they are done, and a
 * restart of a busy server is the only place where they can be seen at full size.
 */
export const startupStep =
  (step: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.timed,
      Effect.tap(([took]) =>
        Duration.toMillis(took) < 50
          ? Effect.void
          : Effect.logInfo("Startup step", { step, ms: Math.round(Duration.toMillis(took)) }),
      ),
      Effect.map(([, value]) => value),
    );
