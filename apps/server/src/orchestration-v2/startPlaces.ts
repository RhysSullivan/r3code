import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";

const FEWEST_PLACES = 8;
const MOST_PLACES = 16;
const QUICK_MS = 5_000;
const SLOW_MS = 20_000;

interface Places {
  readonly semaphore: Semaphore.Semaphore;
  count: number;
  waiting: number;
}
const places = new Map<ProviderInstanceId, Places>();

/**
 * Each provider starts its turns side by side in places of its own, so slow starts hold up nobody
 * else's. While others wait, a quick start adds a place, and a slow one takes half of them away.
 * `timed` wraps the start itself; `started` tells whether there was one.
 */
export const inStartPlace = <A, E, R>(
  providerInstanceId: ProviderInstanceId,
  run: (
    timed: <B, E2, R2>(
      start: Effect.Effect<B, E2, R2>,
      started: (result: B) => boolean,
    ) => Effect.Effect<B, E2, R2>,
  ) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const own = places.get(providerInstanceId) ?? {
        semaphore: Semaphore.makeUnsafe(FEWEST_PLACES),
        count: FEWEST_PLACES,
        waiting: 0,
      };
      places.set(providerInstanceId, own);
      const askedAt = yield* Clock.currentTimeMillis;
      own.waiting++;
      yield* restore(own.semaphore.take(1)).pipe(
        Effect.ensuring(Effect.sync(() => void own.waiting--)),
      );
      const waitedMs = (yield* Clock.currentTimeMillis) - askedAt;
      return yield* restore(
        run((start, started) =>
          Effect.gen(function* () {
            const beganAt = yield* Clock.currentTimeMillis;
            return yield* start.pipe(
              Effect.onExit((exit) =>
                Effect.gen(function* () {
                  const startMs = (yield* Clock.currentTimeMillis) - beganAt;
                  const count =
                    startMs >= SLOW_MS
                      ? Math.max(FEWEST_PLACES, Math.floor(own.count / 2))
                      : startMs <= QUICK_MS &&
                          own.waiting > 0 &&
                          Exit.isSuccess(exit) &&
                          started(exit.value)
                        ? Math.min(MOST_PLACES, own.count + 1)
                        : own.count;
                  if (count !== own.count) {
                    own.count = count;
                    yield* own.semaphore.resize(count);
                  }
                  yield* Effect.logInfo("orchestration-v2.turn-start.place", {
                    providerInstanceId,
                    waitedMs,
                    startMs,
                    places: count,
                    waiting: own.waiting,
                  });
                }),
              ),
            );
          }),
        ),
      ).pipe(Effect.ensuring(own.semaphore.release(1)));
    }),
  );
