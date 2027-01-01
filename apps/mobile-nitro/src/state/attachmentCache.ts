import {
  isComposerAttachmentFileRetained,
  retainComposerAttachmentFile,
} from "@t3tools/client-runtime/state/composer-attachment-files";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PastedTextAttachmentSource } from "@t3tools/contracts/chatAttachment";
import type { PickedAttachment } from "app-t3uikit";
import * as Schema from "effect/Schema";

import { t3Platform } from "../platform/native.ts";
import { whenLaunchSettled } from "../platform/startupTrace.ts";

export const SavedDraftAttachment = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["image", "video", "file"]),
  path: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  thumbnailPath: Schema.String,
  source: Schema.optionalKey(PastedTextAttachmentSource),
  /** Its finished upload, so a send after a relaunch does not send the bytes again. */
  uploadedAttachmentId: Schema.optionalKey(Schema.String),
  uploadEnvironmentId: Schema.optionalKey(EnvironmentId),
});

const kept = new Set<string>();

/**
 * Copies the files of attachments that a saved draft or queued chat names out of the cache, which
 * the OS can purge. Their saved paths stay valid. Files only memory names stay in the cache: nothing
 * could find them again after a relaunch, so anywhere else they would never be deleted.
 */
export async function keepAttachmentFiles(
  attachments: ReadonlyArray<PickedAttachment>,
): Promise<void> {
  const paths = attachments
    .flatMap((attachment) => [attachment.path, attachment.thumbnailPath])
    .filter((path) => path !== "" && !kept.has(path));
  if (paths.length === 0) return;
  for (const path of paths) kept.add(path);
  try {
    await whenLaunchSettled();
    await t3Platform().keepCacheFiles(paths);
  } catch {
    // The cached files still work, and the next save or launch tries again.
    for (const path of paths) kept.delete(path);
  }
}

/** Discarded while something still read them. */
const discarded = new Map<string, PickedAttachment>();

/** Keeps the attachment's file on disk until the returned call, even if its draft lets go of it. */
export function retainAttachmentFile(attachment: { readonly path: string }): () => void {
  return retainComposerAttachmentFile(attachment.path, () => {
    const waiting = discarded.get(attachment.path);
    if (waiting === undefined) return;
    discarded.delete(attachment.path);
    discardAttachmentFiles([waiting]);
  });
}

/** Deletes the attachments' files, once nothing reads them any more. */
export function discardAttachmentFiles(attachments: ReadonlyArray<PickedAttachment>): void {
  for (const attachment of attachments) {
    if (isComposerAttachmentFileRetained(attachment.path)) {
      discarded.set(attachment.path, attachment);
      continue;
    }
    for (const path of [attachment.path, attachment.thumbnailPath]) {
      if (path === "") continue;
      kept.delete(path);
      void t3Platform()
        .removeCacheFiles(path)
        .catch(() => undefined);
    }
  }
}
