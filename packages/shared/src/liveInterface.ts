import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { compareSemverVersions, parseSemver } from "./semver.ts";

/**
 * The folder to serve the interface from. A deploy can publish an interface that is newer than the
 * running program beside it, which open clients pick up without a restart. The program's own copy
 * wins once it is as new, so an update of the program never brings back an older interface.
 */
export const resolveInterfaceDirectory = Effect.fn("resolveInterfaceDirectory")(function* (input: {
  readonly baseDir: string;
  readonly bundledDirectory: string;
  readonly bundledVersion: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(input.baseDir, "interface");
  const version = (yield* fileSystem
    .readFileString(path.join(root, "current"))
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  if (parseSemver(version) === null || version.includes(path.sep)) return input.bundledDirectory;
  if (compareSemverVersions(version, input.bundledVersion) <= 0) return input.bundledDirectory;
  const directory = path.join(root, version);
  const complete = yield* fileSystem
    .exists(path.join(directory, "index.html"))
    .pipe(Effect.orElseSucceed(() => false));
  return complete ? directory : input.bundledDirectory;
});
