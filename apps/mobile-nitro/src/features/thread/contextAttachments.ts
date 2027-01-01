import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import { imageMimeType } from "@t3tools/shared/image";

import { knownRecord, type KnownRecord } from "./composerChips.ts";

/** The file or picture a context record stands for, as the viewers take it. */
export function recordAttachment(
  record: Extract<KnownRecord, { readonly attachmentId: string }>,
): ChatAttachment {
  const { attachmentId: id, name, mimeType, sizeBytes } = record;
  return { type: record.kind, id, name, mimeType, sizeBytes };
}

/** The pictures a message carries as context, which its viewer swipes through. */
export function recordPictures(
  records: ReadonlyArray<ComposerContextRecord>,
): ReadonlyArray<ChatAttachment> {
  return records.flatMap((entry) => {
    const record = knownRecord(entry);
    return record !== undefined &&
      "attachmentId" in record &&
      (record.kind === "image" || imageMimeType(record) !== null)
      ? [recordAttachment(record)]
      : [];
  });
}
