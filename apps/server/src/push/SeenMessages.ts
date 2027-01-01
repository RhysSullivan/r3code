import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

const KEPT = 5_000;
const nameOf = (threadId: ThreadId, id: string) => `${threadId} ${id}`;

export interface Seen {
  readonly threadId: ThreadId;
  readonly ids: ReadonlyArray<string>;
}

/** What the user had in front of them on any device, by chat and the id their screens know it by. */
export class SeenMessages extends Context.Service<
  SeenMessages,
  {
    readonly mark: (seen: Seen) => Effect.Effect<void>;
    /** When that was last, or 0. Clients say it again soon after a restart. */
    readonly at: (threadId: ThreadId, id: string) => number;
    readonly changes: Stream.Stream<Seen>;
  }
>()("t3/push/SeenMessages") {}

const make = Effect.gen(function* () {
  const seenAt = new Map<string, number>();
  const events = yield* PubSub.sliding<Seen>(100);
  return SeenMessages.of({
    mark: Effect.fn("SeenMessages.mark")(function* (seen) {
      const now = yield* Clock.currentTimeMillis;
      for (const id of seen.ids) {
        const name = nameOf(seen.threadId, id);
        seenAt.delete(name);
        seenAt.set(name, now);
      }
      for (const name of [...seenAt.keys()].slice(0, -KEPT)) seenAt.delete(name);
      yield* PubSub.publish(events, seen);
    }),
    at: (threadId, id) => seenAt.get(nameOf(threadId, id)) ?? 0,
    changes: Stream.fromPubSub(events),
  });
});

export const layer = Layer.effect(SeenMessages, make);
