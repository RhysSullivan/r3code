// oxlint-disable effecttsgo/node-builtin-import -- needs nanosecond change times, which FileSystem.stat leaves out, and one synchronous look costs far less than a promise.
import * as NodeFS from "node:fs";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

// A write in the clock tick of an earlier one leaves the same time. Some file systems count seconds.
const SETTLED_MS = 2_000;
// More than anyone reads over and over. Files that were deleted since give way to the others.
const MAX_FILES = 256;

/** Tells one version of a regular file from every other. Undefined for anything else. */
const versionOf = (file: string) => {
  try {
    const stat = NodeFS.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (stat === undefined || !stat.isFile()) return undefined;
    const newest = stat.ctimeNs > stat.mtimeNs ? stat.ctimeNs : stat.mtimeNs;
    return {
      text: `${stat.dev} ${stat.ino} ${stat.size} ${stat.mtimeNs} ${stat.ctimeNs}`,
      newestMs: Number(newest / 1_000_000n),
    };
  } catch {
    return undefined;
  }
};

/**
 * Keeps what `read` made of a file until the file changes, whoever changes it: every call looks at
 * the file's identity, size and change times first, and no write leaves those as they were. What
 * is kept is shared, so callers must not change it. Read with `fresh` before writing the file back.
 */
export const makeFileMemo = <A, E, R>(read: (file: string) => Effect.Effect<A, E, R>) => {
  const kept = new Map<string, { readonly version: string; readonly value: A }>();
  return (file: string, fresh = false): Effect.Effect<A, E, R> =>
    fresh
      ? read(file)
      : Effect.suspend(() => {
          const before = versionOf(file);
          const known = kept.get(file);
          kept.delete(file);
          if (known !== undefined && known.version === before?.text) {
            // The one asked for last is the last to go.
            kept.set(file, known);
            return Effect.succeed(known.value);
          }
          return Effect.gen(function* () {
            const value = yield* read(file);
            const now = yield* Clock.currentTimeMillis;
            // Changed while it was read, or so lately that a next write could look the same.
            if (
              before !== undefined &&
              versionOf(file)?.text === before.text &&
              now - before.newestMs > SETTLED_MS
            ) {
              kept.set(file, { version: before.text, value });
              if (kept.size > MAX_FILES) kept.delete(kept.keys().next().value!);
            }
            return value;
          });
        });
};
