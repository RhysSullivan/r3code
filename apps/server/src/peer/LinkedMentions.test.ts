import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WorkDoneId } from "@t3tools/contracts/workDone";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as LinkedMentions from "./LinkedMentions.ts";

const home = EnvironmentId.make("environment-laptop");
const news = (text: string): LinkedMentions.NewLinkedMention => ({
  home,
  worksFor: ThreadId.make("thread:captain"),
  task: ThreadId.make("thread:task"),
  sender: { threadId: ThreadId.make("thread:task"), title: "task" },
  text,
});
const w1 = WorkDoneId.make("w1");

const layerServer = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "linked-mentions",
  prefix: "t3-linked-mentions-",
});
const layerBase = Layer.merge(
  Layer.succeed(LinkedMentions.LinkedMentionAnswerWait, 0),
  layerServer,
);

it.effect("one that was handed out may have arrived, also when nothing says so", () =>
  Effect.gen(function* () {
    const outbox = yield* LinkedMentions.LinkedMentions;
    const sending = yield* outbox
      .send(news("The shop is live."))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* outbox.next(home, undefined);
    yield* TestClock.adjust("1 minute");
    expect(yield* Fiber.join(sending)).toEqual({ type: "waiting", entry: "w1", isTaken: true });
  }).pipe(
    Effect.scoped,
    Effect.provide(LinkedMentions.layer.pipe(Layer.provideMerge(layerServer))),
  ),
);

it.live("one that arrived is withdrawn there, however much was added to it since", () =>
  Effect.gen(function* () {
    const outbox = yield* LinkedMentions.LinkedMentions;
    yield* outbox.send(news("The shop is live."));
    const first = yield* outbox.next(home, undefined);
    yield* outbox.settle(first!.id, { type: "delivered" }, undefined);
    for (let update = 1; update <= 25; update++) {
      yield* outbox.send({ ...news(`Order ${update}`), entry: w1 });
    }
    expect(yield* outbox.send({ ...news("Never mind."), entry: w1, withdraws: true })).toEqual({
      type: "waiting",
      entry: "w1",
    });
  }).pipe(Effect.provide(LinkedMentions.layer.pipe(Layer.provideMerge(layerBase)))),
);

it.live("a disk that fails for a moment loses nothing that waits", () =>
  Effect.gen(function* () {
    const isBroken = yield* Ref.make(false);
    const fs = yield* FileSystem.FileSystem;
    const layerFs = Layer.succeed(FileSystem.FileSystem, {
      ...fs,
      readFileString: (path, encoding) =>
        Effect.flatMap(Ref.get(isBroken), (broken) =>
          broken
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "Busy",
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: path,
                }),
              )
            : fs.readFileString(path, encoding),
        ),
    });
    const start = Effect.map(
      Layer.build(LinkedMentions.layer.pipe(Layer.provide(layerFs), Layer.fresh)),
      (context) => LinkedMentions.LinkedMentions.pipe(Effect.provideContext(context)),
    ).pipe(Effect.flatten);
    yield* (yield* start).send(news("Please sign."));

    yield* Ref.set(isBroken, true);
    const restarted = yield* start;
    // It fails, and does not take the file for an empty one.
    expect((yield* Effect.exit(restarted.send(news("Sign this too."))))._tag).toBe("Failure");
    yield* Ref.set(isBroken, false);
    expect(yield* restarted.next(home, undefined)).toMatchObject({ text: "Please sign." });
  }).pipe(Effect.scoped, Effect.provide(layerBase)),
);
