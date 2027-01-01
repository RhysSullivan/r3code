import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ZipEntry } from "@t3tools/client-runtime/zip/tree";

import { randomUUID, t3Platform } from "../../platform/native.ts";
import { addSharedAttachmentFiles } from "../../state/composerAttachments.ts";

/** Copies a file out of an open ZIP into a draft; returns why it was left out, if it was. */
export async function addZipEntryToDraft(input: {
  readonly entry: ZipEntry;
  readonly key: string;
  readonly environmentId: EnvironmentId;
}): Promise<string | null> {
  const platform = t3Platform();
  const directory = `zip-entries/${randomUUID()}`;
  // The draft takes its file name and type from the copy's name.
  const name = input.entry.name.replaceAll("/", "_");
  try {
    await platform.writeCacheFileBytes(`${directory}/bytes`, input.entry.bytes.slice().buffer);
    const url = await platform.copyCacheFile(`${directory}/bytes`, `${directory}/file/${name}`);
    const { warnings } = await addSharedAttachmentFiles({
      key: input.key,
      environmentId: input.environmentId,
      fileURLs: [url],
    });
    return warnings.length > 0 ? warnings.join("\n\n") : null;
  } finally {
    void platform.removeCacheFiles(directory).catch(() => undefined);
  }
}
