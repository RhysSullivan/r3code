import { downloadFileName } from "@t3tools/client-runtime/media-actions";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { m } from "../../i18n/messages.ts";
import { fileTransfer, randomUUID, t3Platform } from "../../platform/native.ts";

const DIRECTORY = "attachment-downloads";
/** An app that a file was shared with can still be reading it long after its sheet closed. */
const RETENTION_MS = 24 * 60 * 60_000;

/** Whether {@linkcode downloadToFile} takes `url`. Android and inline data go through memory. */
export const downloadsToFile = (url: string) => Platform.OS === "ios" && /^https?:/i.test(url);

export interface DownloadedFile {
  /** For the cache file calls. */
  readonly path: string;
  /** For the share sheet. */
  readonly fileUrl: string;
}

/**
 * Saves what `url` serves to a file of any size, never in memory, under the name people see when
 * they share it. The caller's file for a day, unless it removes it with {@linkcode discardDownload}.
 */
export async function downloadToFile(
  url: string,
  media: { readonly name: string; readonly mimeType?: string | undefined },
  signal?: AbortSignal,
): Promise<DownloadedFile> {
  const transfer = fileTransfer();
  void transfer.removeOldFiles(DIRECTORY, RETENTION_MS).catch(() => undefined);
  const id = randomUUID();
  const directory = `${DIRECTORY}/${id}`;
  const path = `${directory}/${downloadFileName(media.name, media.mimeType)}`;
  const cancel = () => transfer.cancel(id);
  signal?.throwIfAborted();
  signal?.addEventListener("abort", cancel);
  try {
    const { status, fileUrl } = await transfer.download(id, url, path, () => {});
    if (status < 200 || status >= 300) {
      throw new Error(m(msg("The file could not be loaded. Reconnect and try again.")));
    }
    signal?.throwIfAborted();
    return { path, fileUrl };
  } catch (cause) {
    discardDownload({ path });
    throw cause;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export function discardDownload({ path }: Pick<DownloadedFile, "path">): void {
  void t3Platform()
    .removeCacheFiles(path.slice(0, path.lastIndexOf("/")))
    .catch(() => undefined);
}
