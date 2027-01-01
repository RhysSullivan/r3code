import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Hash from "effect/Hash";
import type * as Path from "effect/Path";

/**
 * Older servers kept a scratch index per checkpoint scope in the common Git directory. Nothing
 * writes these any more; storage cleanup clears a deleted chat's.
 */
const DIRECTORY = "t3-checkpoint-indexes";

const hex = (value: string) => (Hash.string(value) >>> 0).toString(16).padStart(8, "0");

/** Names every capture index of a scope, whatever folder it captured. */
export const scopeDirectoryPrefix = (scopeRefPrefix: string) => `${hex(scopeRefPrefix)}-`;

export const storeRoot = (path: Path.Path, gitCommonDir: string) =>
  path.join(gitCommonDir, DIRECTORY);

/** Removes the capture indexes of scopes whose refs were deleted. */
export const removeForScopes = Effect.fn("GitVcsDriver.checkpoints.removeCaptureIndexes")(
  function* (
    fileSystem: FileSystem.FileSystem,
    path: Path.Path,
    gitCommonDir: string,
    scopeRefPrefixes: Iterable<string>,
  ) {
    const root = storeRoot(path, gitCommonDir);
    const prefixes = [...scopeRefPrefixes].map(scopeDirectoryPrefix);
    const entries = yield* fileSystem.readDirectory(root);
    yield* Effect.forEach(
      entries.filter((entry) => prefixes.some((prefix) => entry.startsWith(prefix))),
      (entry) => fileSystem.remove(path.join(root, entry), { recursive: true, force: true }),
      { discard: true },
    );
  },
  (effect) => Effect.ignore(effect),
);

/**
 * Git's boolean rules: a valueless key is true, an empty value false, and an integer true unless
 * zero. Integers parse as strtoimax base 0 does (leading space, 0x hex, 0 octal), then a k/m/g unit.
 */
export const gitBool = (value: string | null) => {
  if (value === null) return true;
  if (/^(?:true|yes|on)$/i.test(value)) return true;
  const integer = /^\s*[+-]?(?:0x([\da-f]+)|([1-9]\d*|0[0-7]*))[kmg]?$/i.exec(value);
  return integer !== null && /[1-9a-f]/i.test(integer[1] ?? integer[2]!);
};
