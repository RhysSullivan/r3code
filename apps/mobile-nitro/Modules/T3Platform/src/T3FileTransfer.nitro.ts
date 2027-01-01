import { iOS, type HybridObject } from "nitro-core";

export * from "#nitro/T3FileTransfer";

export type FileUploadAnswer = {
  status: number;
  body: string;
};

export type FileDownloadAnswer = {
  status: number;
  contentType?: string;
  sizeBytes: number;
  /** For the system's sheets and viewers. */
  fileUrl: string;
};

/**
 * Files of any size between the app's cache and a server, never in memory. A transfer under way
 * goes on while the app is away. Android sends with `T3Platform.uploadCacheFile`.
 */
@iOS({ language: "swift", implementation: { className: "HybridT3FileTransfer" } })
export declare class T3FileTransfer extends HybridObject {
  public constructor();

  /**
   * POSTs the cache file at `path` to `url`: all of it, or `length` bytes from `offset`.
   * `onRequest` is called when the request begins, after a piece is copied. Rejects when the
   * request ended without an answer. {@linkcode cancel} with the same `id` aborts it.
   */
  upload(
    id: string,
    url: string,
    path: string,
    contentType: string,
    offset: number,
    length: number | undefined,
    onRequest: () => void,
    onSent: (sentBytes: number, totalBytes: number) => void,
  ): Promise<FileUploadAnswer>;

  /**
   * Saves what `url` serves as the cache file at `path`; an error status saves nothing.
   * `totalBytes` is -1 when the server does not say.
   */
  download(
    id: string,
    url: string,
    path: string,
    onReceived: (receivedBytes: number, totalBytes: number) => void,
  ): Promise<FileDownloadAnswer>;

  /** Aborts the transfer started with `id`; its promise rejects. Unknown ids are fine. */
  cancel(id: string): void;

  /** Whether the cache file at `path` is there and opens. */
  isReadable(path: string): Promise<boolean>;

  /** Removes what lies directly in the cache directory for longer than `olderThanMs`. */
  removeOldFiles(directory: string, olderThanMs: number): Promise<void>;
}
