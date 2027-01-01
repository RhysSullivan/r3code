import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

/** Groups items for as long as `window`. A prompt item goes out at once, with those before it. */
export const groupUntilPrompt =
  <A>(options: {
    readonly window: Duration.Duration;
    readonly maxItems: number;
    readonly isPrompt: (item: A) => boolean;
  }) =>
  <E, R>(stream: Stream.Stream<A, E, R>) =>
    Stream.aggregateWithin(
      stream,
      Sink.fold(
        (): Array<A> => [],
        (items) => {
          const last = items.at(-1);
          return items.length < options.maxItems && (last === undefined || !options.isPrompt(last));
        },
        (items, item: A) => Effect.succeed([...items, item]),
      ),
      Schedule.spaced(options.window),
    );
