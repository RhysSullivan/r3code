import {
  downloadPhoneFileText,
  MOBILE_FULL_FILE_MAX_BYTES,
} from "@t3tools/client-runtime/file-preview";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useShownValue } from "../../lib/useShownValue";
import { useAssetUrlState } from "../../state/assets";

export { MOBILE_FULL_FILE_MAX_BYTES };

/**
 * A refresh can keep the URL, so the key also carries the revision it downloads for. No idle TTL:
 * the revision cannot see a same-size edit, so a reopened file downloads its text again.
 */
const fullFileTextAtom = Atom.family((key: string) => {
  const [uri] = JSON.parse(key) as [string, string];
  return connectionAtomRuntime
    .atom(downloadPhoneFileText(uri))
    .pipe(Atom.withLabel(`full-file-text:${key}`));
});

const noFullFileTextAtom = Atom.make(AsyncResult.success(null));

/**
 * Downloads a thread file's full text past the 1 MB RPC preview; null while loading, after a
 * failure, or when disabled. A new `revision` downloads it again.
 */
export function useFullFileText(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly absolutePath: string | null;
  readonly revision: string;
}): string | null {
  const { threadId, absolutePath } = input;
  // Workspace-file URLs serve only previewable types; an attachment download serves any file.
  const resource = useMemo<AssetResource | null>(
    () =>
      threadId === null || absolutePath === null
        ? null
        : { _tag: "media-file", threadId, path: absolutePath, disposition: "attachment" },
    [threadId, absolutePath],
  );
  const assetUrl = useAssetUrlState(input.environmentId, resource, input.revision);
  const uri = resource !== null && assetUrl._tag === "Success" ? assetUrl.url : null;
  const result = useAtomValue(
    uri === null ? noFullFileTextAtom : fullFileTextAtom(JSON.stringify([uri, input.revision])),
  );
  // The caller keeps showing the 1 MB preview and its partial-file notice.
  return useShownValue(
    JSON.stringify([input.environmentId, resource, input.revision]),
    AsyncResult.isSuccess(result) ? result.value : null,
  );
}
