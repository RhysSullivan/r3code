import { useAtomValue } from "@effect/atom-react";
import {
  downloadPhoneFileText,
  MOBILE_FULL_FILE_MAX_BYTES,
} from "@t3tools/client-runtime/file-preview";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useAssetUrl } from "../../state/assets.ts";

/**
 * A refresh can keep the URL, so the key also carries the size it downloads for. No idle TTL:
 * the size cannot show a same-size edit, so a reopened file downloads its text again.
 */
const fullFileTextAtom = Atom.family((key: string) => {
  const [url] = JSON.parse(key) as [string, number];
  return connectionAtomRuntime
    .atom(downloadPhoneFileText(url))
    .pipe(Atom.withLabel(`nitro:full-file-text:${key}`));
});

const noFullFileTextAtom = Atom.make(AsyncResult.success(null));

/**
 * apps/mobile's useFullFileText: a thread file's whole text past the 1 MB preview. Null while it
 * loads, after a failure, and for a preview that is already whole or a file too large for a phone.
 */
export function useFullFileText(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly absolutePath: string;
  readonly preview: { readonly truncated: boolean; readonly byteLength: number } | null;
}): string | null {
  const { preview } = input;
  const byteLength = preview?.byteLength ?? 0;
  // Workspace-file URLs serve only previewable types; an attachment download serves any file.
  const resource: AssetResource | null =
    preview?.truncated === true && byteLength <= MOBILE_FULL_FILE_MAX_BYTES
      ? {
          _tag: "media-file",
          threadId: input.threadId,
          path: input.absolutePath,
          disposition: "attachment",
        }
      : null;
  const url = useAssetUrl(input.environmentId, resource);
  const result = useAtomValue(
    url === null || resource === null
      ? noFullFileTextAtom
      : fullFileTextAtom(JSON.stringify([url, byteLength])),
  );
  return AsyncResult.isSuccess(result) ? result.value : null;
}
