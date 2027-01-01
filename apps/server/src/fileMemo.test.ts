import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { makeFileMemo } from "./fileMemo.ts";

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "t3-file-memo-" });
  let reads = 0;
  const memo = makeFileMemo((file) =>
    Effect.suspend(() => {
      reads += 1;
      return fs.readFileString(file).pipe(
        Effect.option,
        Effect.map((text) => ({ text })),
      );
    }),
  );
  const ask = (file: string, fresh?: boolean) =>
    Effect.gen(function* () {
      const before = reads;
      const { text } = yield* memo(file, fresh);
      return { text: Option.getOrNull(text), read: reads > before };
    });
  return { fs, file: path.join(folder, "a.json"), other: path.join(folder, "b.json"), ask };
});
// Later than every change the test makes, so each counts as settled.
const settle = TestClock.setTime(4_102_444_800_000);

it.effect("a file is read once until it changes, however it changes", () =>
  Effect.gen(function* () {
    const { fs, file, other, ask } = yield* fixture;
    yield* settle;
    yield* fs.writeFileString(file, "one");
    assert.deepEqual(yield* ask(file), { text: "one", read: true });
    assert.deepEqual(yield* ask(file), { text: "one", read: false });
    assert.deepEqual(yield* ask(file, true), { text: "one", read: true }, "asked for fresh");

    // The same size, with the old time put back.
    const { atime, mtime } = yield* fs.stat(file);
    yield* fs.writeFileString(file, "two");
    yield* fs.utimes(file, Option.getOrThrow(atime), Option.getOrThrow(mtime));
    assert.deepEqual(yield* ask(file), { text: "two", read: true });
    assert.deepEqual(yield* ask(file), { text: "two", read: false });

    // Replaced as a whole, as every atomic write does.
    yield* fs.writeFileString(other, "six");
    yield* fs.rename(other, file);
    assert.deepEqual(yield* ask(file), { text: "six", read: true });

    yield* fs.remove(file);
    assert.deepEqual(yield* ask(file), { text: null, read: true });
    assert.deepEqual(yield* ask(file), { text: null, read: true }, "a missing file is looked for");
    yield* fs.writeFileString(file, "new");
    assert.deepEqual(yield* ask(file), { text: "new", read: true });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("nothing is kept of a file that changed a moment ago, or of a link", () =>
  Effect.gen(function* () {
    const { fs, file, other, ask } = yield* fixture;
    yield* fs.writeFileString(file, "one");
    const changed = Option.getOrThrow((yield* fs.stat(file)).mtime).getTime();
    yield* TestClock.setTime(changed + 1_000);
    yield* ask(file);
    assert.isTrue((yield* ask(file)).read);
    yield* settle;
    yield* fs.symlink(file, other);
    yield* ask(other);
    assert.isTrue((yield* ask(other)).read);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the files that are asked for, and lets go of the ones nobody asks for", () =>
  Effect.gen(function* () {
    const { fs, file, ask } = yield* fixture;
    yield* settle;
    yield* fs.writeFileString(file, "often");
    yield* ask(file);
    const rare = Array.from({ length: 300 }, (_, index) => `${file}.${index}`);
    for (const one of rare) {
      yield* fs.writeFileString(one, "rare");
      yield* ask(one);
      assert.isFalse((yield* ask(file)).read);
    }
    assert.isFalse((yield* ask(rare.at(-1)!)).read);
    assert.isTrue((yield* ask(rare[0]!)).read);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
