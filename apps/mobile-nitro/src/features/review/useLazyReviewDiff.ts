import { useAtomValue } from "@effect/atom-react";
import { reviewFilePatchQueries } from "@t3tools/client-runtime/state/review";
import {
  createLazyReviewFiles,
  patchIndicesToRequest,
  shownPatchIndices,
} from "@t3tools/client-runtime/state/review-lazy-files";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useCallback, useMemo, useState } from "react";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { reviewEnvironment } from "../../state/review.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import {
  buildReviewParsedDiff,
  type ReviewParsedDiff,
  type ReviewRenderableFile,
  type ReviewSectionItem,
} from "./reviewModel.ts";

const lazyReviewFile = createLazyReviewFiles<ReviewRenderableFile>();

/**
 * apps/mobile's per-file loading: a diff past the server's size limit reads each file's patch on
 * its own, the ones near what the reader looks at first. Null for a diff that arrived whole.
 */
export function useLazyReviewDiff(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly section: ReviewSectionItem | null;
  readonly ignoreWhitespace: boolean;
  readonly hideTestFiles: boolean;
}) {
  const { environmentId, cwd, ignoreWhitespace, hideTestFiles } = input;
  const m = useMessages();
  const locale = useLocale();
  const source = input.section?.source;
  const lazySource = source?.truncated && source.files ? source : null;
  const lazyFiles = lazySource?.files;
  const readsGroups = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.reviewFileGroups === true,
  );
  const scope = JSON.stringify([
    environmentId,
    cwd,
    lazySource?.kind,
    source?.baseRef,
    ignoreWhitespace,
  ]);
  const seeds = useMemo(
    () => shownPatchIndices(lazyFiles ?? [], hideTestFiles, null),
    [lazyFiles, hideTestFiles],
  );
  const [requested, setRequested] = useState<{ scope: string; indices: ReadonlyArray<number> }>({
    scope,
    indices: [],
  });
  const queries = useMemo(() => {
    if (cwd === null || !lazySource) return [];
    const queryAt = reviewFilePatchQueries(reviewEnvironment.diffFilePatch, {
      environmentId,
      files: lazySource.files ?? [],
      sourceKind: lazySource.kind,
      input: {
        cacheKey: scope,
        // Newer preview revisions refresh patches read under an older one.
        preview: {
          cwd,
          sourceKind: lazySource.kind,
          ...(ignoreWhitespace ? { ignoreWhitespace } : {}),
        },
        request: {
          cwd,
          ...(ignoreWhitespace ? { ignoreWhitespace } : {}),
          ...(lazySource.baseRef ? { baseRef: lazySource.baseRef } : {}),
          ...(lazySource.mergeBase ? { mergeBase: lazySource.mergeBase } : {}),
        },
      },
    });
    const wanted = new Set([...seeds, ...(requested.scope === scope ? requested.indices : [])]);
    return (lazySource.files ?? []).map((_, index) => (wanted.has(index) ? queryAt(index) : null));
  }, [cwd, environmentId, ignoreWhitespace, lazySource, requested, scope, seeds]);
  const parsedQuery = useMemo(
    () =>
      Atom.family((query: ReturnType<typeof reviewEnvironment.diffFilePatch>) =>
        Atom.map(query, (result) =>
          AsyncResult.map(result, (patch) => ({
            source: patch,
            parsed: buildReviewParsedDiff(patch.diff, patch.diffHash, m),
          })),
        ),
      ),
    [m],
  );
  const patches = useAtomValue(
    useMemo(
      () => Atom.make((get) => queries.map((query) => (query ? get(parsedQuery(query)) : null))),
      [queries, parsedQuery],
    ),
  );
  /** Loads around the file the reader reached; `retry` asks again for one that failed. */
  const loadFile = useCallback(
    (fileId: string | null, retry = false) => {
      const index =
        fileId === null ? -1 : (lazyFiles?.findIndex((file) => file.path === fileId) ?? -1);
      if (index < 0) return;
      setRequested((current) => {
        const previous = current.scope === scope ? current.indices : [];
        const added = patchIndicesToRequest({
          files: lazyFiles ?? [],
          hideTestFiles,
          index,
          seeds,
          previous,
          readsGroups,
        });
        return added.length === 0 ? current : { scope, indices: [...previous, ...added] };
      });
      const query = queries[index];
      if (retry && query && patches[index]?._tag === "Failure") appAtomRegistry.refresh(query);
    },
    [hideTestFiles, lazyFiles, patches, queries, readsGroups, scope, seeds],
  );
  const parsed = useMemo((): ReviewParsedDiff | null => {
    if (!lazySource?.files) return null;
    const files = lazySource.files.map((stat, index) =>
      lazyReviewFile(stat, lazySource.diffHash, patches[index], m, locale),
    );
    return {
      kind: "files",
      files,
      fileCount: files.length,
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0),
      notice: null,
    };
  }, [lazySource, patches, m, locale]);
  return { parsed, loadFile };
}
