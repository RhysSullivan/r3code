/**
 * A preview past the server's size limit lists its files without all of their changes. A client
 * then reads each file's patch on its own, the ones near what the reader looks at first. These are
 * the rules for that; the apps bring their own queries and diff model.
 */
import type { ReviewDiffFileStat, ReviewDiffPreviewSource } from "@t3tools/contracts/review";
import { REVIEW_FILE_GROUP_LIMIT } from "@t3tools/contracts/review";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, mSource, type M } from "gt-i18n";

import { reviewFileGroupSize } from "./review.ts";

/** Patches to load around `index` (or from the top): the next files the review will show. */
export function shownPatchIndices(
  files: ReadonlyArray<{ readonly path: string }>,
  hideTestFiles: boolean,
  index: number | null,
  count = 3,
): ReadonlyArray<number> {
  const isShown = (position: number) => {
    const file = files[position];
    return file !== undefined && !(hideTestFiles && isTestChangedFile(file.path));
  };
  if (index !== null && !isShown(index)) return [index];
  const shown: number[] = [];
  for (let position = index ?? 0; position < files.length && shown.length < count; position += 1) {
    if (isShown(position)) shown.push(position);
  }
  return shown;
}

/**
 * The patches to ask for when the reader reaches the file at `index`, besides the `seeds` and
 * those in `previous`. A server that answers groups gets a few more in the same read.
 */
export function patchIndicesToRequest(input: {
  readonly files: ReadonlyArray<ReviewDiffFileStat>;
  readonly hideTestFiles: boolean;
  readonly index: number;
  readonly seeds: ReadonlyArray<number>;
  readonly previous: ReadonlyArray<number>;
  readonly readsGroups: boolean;
}): ReadonlyArray<number> {
  const { files, hideTestFiles, seeds, previous } = input;
  const nearby = shownPatchIndices(files, hideTestFiles, input.index);
  const missing = nearby.find((next) => !seeds.includes(next) && !previous.includes(next));
  // One read of many files takes about the time of one, so the reader does not wait at each.
  const upcoming =
    input.readsGroups && missing !== undefined
      ? shownPatchIndices(files, hideTestFiles, missing, REVIEW_FILE_GROUP_LIMIT)
      : [];
  const size = reviewFileGroupSize(upcoming.map((next) => files[next]!));
  const wanted = new Set([...nearby, ...upcoming.slice(0, size)]);
  return [...wanted].filter((next) => !previous.includes(next));
}

export type ParsedFilePatch<File> = AsyncResult.AsyncResult<
  {
    readonly source: ReviewDiffPreviewSource;
    readonly parsed:
      | { readonly kind: "files"; readonly files: ReadonlyArray<File> }
      | { readonly kind: "empty" | "raw" };
  },
  unknown
>;

/** One row per file of such a preview, filled in once its own patch arrives. */
export function createLazyReviewFiles<File extends { readonly path: string }>() {
  interface Cached {
    readonly stat: ReviewDiffFileStat;
    readonly diffHash: string;
    readonly locale: string;
    readonly file: File;
  }
  const loadedFiles = new WeakMap<ParsedFilePatch<File>, Cached>();
  // A file not requested yet has no patch to key on, so its placeholder is kept by stat.
  const unrequestedFiles = new WeakMap<ReviewDiffFileStat, Cached>();
  return function lazyReviewFile(
    stat: ReviewDiffFileStat,
    diffHash: string,
    patch: ParsedFilePatch<File> | null | undefined,
    resolve: M = mSource,
    locale = "",
  ): File {
    const cached = patch ? loadedFiles.get(patch) : unrequestedFiles.get(stat);
    if (cached && cached.stat === stat && cached.diffHash === diffHash && cached.locale === locale)
      return cached.file;
    const parsed = patch?._tag === "Success" ? patch.value.parsed : null;
    const sourceFiles = patch?._tag === "Success" ? patch.value.source.files : undefined;
    const loaded =
      parsed?.kind === "files"
        ? (parsed.files.find((file) => file.path === stat.path) ??
          (parsed.files.length === 1 &&
          sourceFiles?.length === 1 &&
          sourceFiles[0]?.path === stat.path
            ? parsed.files[0]
            : undefined))
        : undefined;
    const file = {
      ...(loaded ?? {
        path: stat.path,
        previousPath: stat.previousPath,
        changeType: stat.changeType ?? ("change" as const),
        languageHint: null,
        additionLines: [],
        deletionLines: [],
        rows: [],
        cacheKey: `${diffHash}:${stat.path}`,
      }),
      id: stat.path,
      path: stat.path,
      previousPath: stat.previousPath,
      additions: stat.additions,
      deletions: stat.deletions,
      ...(patch?._tag === "Success"
        ? patch.value.source.truncated
          ? {
              notice: resolve(
                msg("File preview exceeds the size limit. Counts include all changes."),
              ),
            }
          : loaded
            ? {}
            : { notice: resolve(msg("Could not display file preview.")) }
        : {
            notice:
              patch?._tag === "Failure"
                ? resolve(msg("Could not load diff. Select the file to retry."))
                : resolve(msg("Loading diff…")),
          }),
    } as unknown as File;
    const entry = { stat, diffHash, locale, file };
    if (patch) loadedFiles.set(patch, entry);
    else unrequestedFiles.set(stat, entry);
    return file;
  };
}
