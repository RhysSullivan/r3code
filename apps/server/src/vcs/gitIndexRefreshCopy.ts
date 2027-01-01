import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { releaseIndexLock } from "./gitIndexLock.ts";

// A copy keeps the mtime of the index it was made from, so only its name can tell its age.
export const indexRefreshCopyPath = (indexPath: string, createdAt: number, id: number) =>
  `${indexPath}.t3-refresh-${createdAt}-${process.pid}-${id}`;

// A force-killed Git cannot remove its own lock. Untraced: the refresh has the span.
export const removeIndexRefreshCopy = Effect.fnUntraced(function* (copyPath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.all(
    [
      fileSystem.remove(copyPath, { force: true }).pipe(Effect.ignore),
      releaseIndexLock(`${copyPath}.lock`),
    ],
    { concurrency: "unbounded", discard: true },
  );
});
