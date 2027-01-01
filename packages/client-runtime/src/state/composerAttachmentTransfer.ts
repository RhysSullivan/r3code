import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatFileAttachment,
  type ChatImageAttachment,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type UploadChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import type { ServerConfig } from "@t3tools/contracts/server";
import { imageMimeType } from "@t3tools/shared/image";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, mSource, msg } from "gt-i18n";

import { ConnectionTransientError } from "../connection/model.ts";
import {
  resolveMarkedText,
  translatableDetail,
  translatableError,
} from "../errors/translatable.ts";
import { resolveAssetUrl } from "./assets.ts";
import {
  type AttachmentCreateUploadUrlCommand,
  type AttachmentRemoveCommand,
  directFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
  isAssetAttachmentNotFoundFailure,
  RESUMABLE_UPLOAD_MIN_BYTES,
  runAttachmentUploadCycle,
  runResumableUpload,
  type UploadPieceAnswer,
  verifyPersistedAttachmentUpload,
} from "./attachments.ts";
import {
  attachmentUploadAdvice,
  attachmentUploadError,
  type AttachmentUploadError,
  type AttachmentUploadStatus,
  type createAttachmentUploadRegistry,
} from "./attachmentUploads.ts";
import { type AtomCommand, runAtomCommand, squashAtomCommandFailure } from "./runtime.ts";

/** What a phone app's draft attachment says about itself, wherever its bytes are. */
export interface ComposerAttachment {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  /** Only a file's goes along with its message. */
  readonly source?: ChatFileAttachment["source"] | UploadChatImageAttachment["source"];
  readonly uploadedAttachmentId?: string;
  readonly uploadEnvironmentId?: EnvironmentId;
}

export type UploadedComposerAttachment =
  | UploadChatImageAttachment
  | ChatImageAttachment
  | ChatFileAttachment;

/** Promote document-picked images only when their originals fit the image contract. */
export function isComposerImageAttachment(
  attachment: Pick<ComposerAttachment, "type" | "name" | "mimeType" | "sizeBytes">,
): boolean {
  return (
    attachment.type === "image" ||
    (attachment.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES &&
      imageMimeType(attachment) !== null)
  );
}

export function composerAttachmentUploadKey(
  environmentId: EnvironmentId,
  attachmentId: string,
): string {
  return `${environmentId}:${attachmentId}`;
}

type FileCapability = ServerConfig["environment"]["capabilities"]["fileAttachments"];

type UploadServerConfig = {
  readonly environment: { readonly capabilities: { readonly fileAttachments?: FileCapability } };
};

export function canUploadComposerAttachment(
  attachment: Pick<ComposerAttachment, "type" | "sizeBytes">,
  config: UploadServerConfig | null | undefined,
): boolean {
  const capabilities = config?.environment.capabilities;
  return (
    capabilities !== undefined &&
    (attachment.type === "image" ||
      (capabilities.fileAttachments !== undefined &&
        attachment.sizeBytes <= capabilities.fileAttachments.maxUploadBytes))
  );
}

/** Render callers pass `useMessages()` so the reason follows a language switch. */
export function composerAttachmentUploadBlockReason(
  input: {
    readonly environmentId: EnvironmentId;
    readonly attachments: ReadonlyArray<ComposerAttachment>;
    readonly connected: boolean;
    readonly serverConfig: UploadServerConfig | null;
    readonly states: Readonly<Record<string, AttachmentUploadStatus>>;
  },
  resolve: M = mSource,
): string | null {
  if (!input.connected) return null;
  for (const attachment of input.attachments) {
    if (!canUploadComposerAttachment(attachment, input.serverConfig)) continue;
    const state = input.states[composerAttachmentUploadKey(input.environmentId, attachment.id)];
    if (state?.status === "failed") {
      return resolveMarkedText(
        state.i18nMessage ?? [msg("Retry or remove the failed attachment")],
        resolve,
      );
    }
  }
  return null;
}

export function composerAttachmentsStillUploading(input: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ComposerAttachment>;
  readonly serverConfig: UploadServerConfig | null;
  readonly states: Readonly<Record<string, AttachmentUploadStatus>>;
}): boolean {
  return input.attachments.some((attachment) => {
    if (!canUploadComposerAttachment(attachment, input.serverConfig)) return false;
    const state = input.states[composerAttachmentUploadKey(input.environmentId, attachment.id)];
    return state?.status !== "ready" && state?.status !== "failed";
  });
}

export function withUploadedAttachmentReferences<A extends ComposerAttachment>(input: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<A>;
  readonly uploadedAttachments: ReadonlyArray<UploadedComposerAttachment>;
}): ReadonlyArray<A> {
  return input.attachments.map((attachment, index) => {
    const uploaded = input.uploadedAttachments[index];
    // Files-picked images upload as images; compare wire types to retain uploaded ids and avoid re-uploading.
    const uploadedAs = isComposerImageAttachment(attachment) ? "image" : attachment.type;
    if (
      !uploaded ||
      !("id" in uploaded) ||
      uploadedAs !== uploaded.type ||
      (attachment.uploadedAttachmentId === uploaded.id &&
        attachment.uploadEnvironmentId === input.environmentId)
    ) {
      return attachment;
    }
    return {
      ...attachment,
      uploadedAttachmentId: uploaded.id,
      uploadEnvironmentId: input.environmentId,
    };
  });
}

/** Promote Files-picked images consistently in headers, payloads and references or ChatImageAttachment rejects them. */
function wireMimeType(attachment: ComposerAttachment): string {
  if (!isComposerImageAttachment(attachment)) return attachment.mimeType;
  return supportedImageWireMimeType(attachment);
}

function supportedImageWireMimeType(
  attachment: ComposerAttachment,
): (typeof PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES)[number] {
  const inferred = imageMimeType(attachment);
  const mimeType = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find(
    (type) => type === attachment.mimeType.toLowerCase() || type === inferred,
  );
  if (!mimeType) {
    throw translatableError(msg`Unsupported image type for '${{ name: attachment.name }}'.`);
  }
  return mimeType;
}

/** An uploaded attachment as a message refers to it. */
export function uploadedAttachmentReference(
  attachment: ComposerAttachment,
  id: string,
): ChatImageAttachment | ChatFileAttachment {
  const fields = {
    id,
    name: attachment.name,
    mimeType: wireMimeType(attachment),
    sizeBytes: attachment.sizeBytes,
  };
  return isComposerImageAttachment(attachment)
    ? { type: "image", ...fields }
    : {
        type: "file",
        ...fields,
        ...(attachment.source && "_tag" in attachment.source ? { source: attachment.source } : {}),
      };
}

function attachmentUploadInput(attachment: ComposerAttachment) {
  const fields = { name: attachment.name, sizeBytes: attachment.sizeBytes };
  return isComposerImageAttachment(attachment)
    ? { ...fields, mimeType: supportedImageWireMimeType(attachment) }
    : { type: "file" as const, ...fields, mimeType: attachment.mimeType };
}

const UPLOAD_STALL_CHECK_MS = 10_000;
const RETRYABLE_UPLOAD_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/**
 * iOS finishes the request under way while the app is in the background, so a piece is as large as
 * a phone can spare room for. Another route may pass a proxy that takes less than 100 MB.
 */
const DIRECT_PIECE_BYTES = 256 * 1024 * 1024;
const PIECE_BYTES = 32 * 1024 * 1024;
const PIECE_STALL_TIMEOUT_MS = 60_000;

const decodePieceAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ receivedBytes: Schema.Number })),
);

export interface AttachmentBytesRequest<A> {
  readonly attachment: A;
  readonly url: string;
  readonly contentType: string;
  /** The part of the file to send; without it, all of it. */
  readonly piece: { readonly offset: number; readonly length: number } | null;
  readonly signal: AbortSignal;
  /** Call when the request begins, after preparing its body. */
  readonly onRequest: () => void;
  readonly onSent: (sentBytes: number, totalBytes: number) => void;
}

/** What an app gives the shared uploads. Read at use, so its state modules can load in any order. */
export interface AttachmentTransferHost<A extends ComposerAttachment> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly commands: {
    readonly createUploadUrl: AttachmentCreateUploadUrlCommand<unknown>;
    readonly remove: AttachmentRemoveCommand<unknown>;
    readonly checkHttpOrigin: AtomCommand<EnvironmentId, void, unknown>;
  };
  readonly createAssetUrl: (query: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly resource: { readonly _tag: "attachment"; readonly attachmentId: string };
    };
  }) => Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>;
  readonly hasScope: (
    environmentId: EnvironmentId,
    scope: typeof AuthOrchestrationOperateScope,
  ) => boolean;
  /** Where the environment is connected now; null when it is not. */
  readonly httpBaseUrl: (environmentId: EnvironmentId) => string | null;
  readonly isDirectRoute: (
    environmentId: EnvironmentId,
    tailscalePeer: NonNullable<FileCapability>["tailscalePeer"],
  ) => boolean;
  readonly fileCapability: (environmentId: EnvironmentId) => Promise<FileCapability>;
  /** Whether the attachment's bytes are in a file, which can go in pieces. */
  readonly isFileBacked: (attachment: A) => boolean;
  /** Posts the bytes. Rejects when the request ended without an answer. */
  readonly send: (
    request: AttachmentBytesRequest<A>,
  ) => Promise<{ readonly status: number; readonly body: string }>;
  /** Rejects when the attachment's own bytes cannot be read, which no retry repairs. */
  readonly assertReadable: (attachment: A) => Promise<void>;
}

/** Uploads a phone app's draft attachments over what the app's host gives it. */
export function createAttachmentTransfer<A extends ComposerAttachment>(
  host: AttachmentTransferHost<A>,
) {
  const canOperate = (environmentId: EnvironmentId) =>
    host.hasScope(environmentId, AuthOrchestrationOperateScope);

  function requireUploadAccess(environmentId: EnvironmentId): void {
    if (!canOperate(environmentId)) {
      throw translatableError(msg("This connection cannot upload attachments."));
    }
  }

  async function releasePendingAttachmentUploads(
    environmentId: EnvironmentId,
    attachmentIds: ReadonlyArray<string>,
  ): Promise<void> {
    const deleteOnce = async (attachmentId: string): Promise<boolean> => {
      if (!canOperate(environmentId)) {
        throw new Error("This connection cannot delete pending attachments.");
      }
      const result = await runAtomCommand(
        host.registry,
        host.commands.remove,
        { environmentId, input: { attachmentId } },
        { reportFailure: false, reportDefect: false },
      );
      return (
        result._tag === "Success" ||
        isAssetAttachmentNotFoundFailure(squashAtomCommandFailure(result))
      );
    };

    const failedAttachmentIds: string[] = [];
    for (const attachmentId of attachmentIds) {
      if (!(await deleteOnce(attachmentId)) && !(await deleteOnce(attachmentId))) {
        failedAttachmentIds.push(attachmentId);
      }
    }
    if (failedAttachmentIds.length > 0) {
      throw new Error(
        `Could not delete ${failedAttachmentIds.length} pending attachment upload(s): ${failedAttachmentIds.join(", ")}.`,
      );
    }
  }

  const releaseCreatedUploadQuietly = (environmentId: EnvironmentId, attachmentId: string) =>
    Effect.tryPromise({
      try: () => releasePendingAttachmentUploads(environmentId, [attachmentId]),
      catch: attachmentUploadError,
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "[attachments] could not delete an abandoned pending upload",
          error.cause,
        ),
      ),
    );

  /** What the servers have of files that are still being sent, by environment and attachment. */
  const unfinishedUploads = new Map<string, string>();

  /** Deletes what the server has of a file that is no longer wanted. */
  function discardUnfinishedUpload(environmentId: EnvironmentId, attachmentId: string): void {
    const key = composerAttachmentUploadKey(environmentId, attachmentId);
    const uploadId = unfinishedUploads.get(key);
    if (uploadId === undefined) return;
    unfinishedUploads.delete(key);
    Effect.runFork(releaseCreatedUploadQuietly(environmentId, uploadId));
  }

  /** Ends with the signal, or once nothing was sent for a while. */
  async function sendPiece(
    attachment: A,
    piece: { readonly url: string; readonly offset: number; readonly length: number },
    signal: AbortSignal,
    onSent: (bytes: number) => void,
  ): Promise<UploadPieceAnswer | null> {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal.addEventListener("abort", cancel);
    if (signal.aborted) cancel();
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let isRequested = false;
    const armStallTimeout = () => {
      isRequested = true;
      clearTimeout(stallTimer);
      // oxlint-disable-next-line effecttsgo/global-timers -- restarted by a native callback
      stallTimer = setTimeout(cancel, PIECE_STALL_TIMEOUT_MS);
    };
    const { offset, length, url } = piece;
    try {
      const result = await host
        .send({
          attachment,
          url,
          contentType: wireMimeType(attachment),
          piece: offset === 0 && length === attachment.sizeBytes ? null : { offset, length },
          signal: abort.signal,
          onRequest: armStallTimeout,
          onSent: (bytes) => {
            armStallTimeout();
            onSent(bytes);
          },
        })
        .catch(async (cause: unknown) => {
          // Before the request it was the file, not the connection.
          if (signal.aborted || !isRequested) throw cause;
          // A file that cannot be read fails like a lost connection, but on every attempt.
          await host.assertReadable(attachment);
          return null;
        });
      if (result === null) return null;
      return {
        status: result.status,
        receivedBytes:
          result.status === 200
            ? (Option.getOrNull(decodePieceAnswer(result.body))?.receivedBytes ?? null)
            : null,
      };
    } finally {
      clearTimeout(stallTimer);
      signal.removeEventListener("abort", cancel);
    }
  }

  async function sendWhole(
    environmentId: EnvironmentId,
    attachment: A,
    url: string,
    signal: AbortSignal,
    onProgress: ((progress: number) => void) | undefined,
    onTransportFailure: () => void,
  ): Promise<void> {
    if (signal.aborted) throw new Error("Upload cancelled.");
    requireUploadAccess(environmentId);
    // Reconnects can move a queued upload off the direct route after selection.
    if (attachment.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      const files = await host.fileCapability(environmentId);
      const limit = directFileAttachmentUploadBytes(
        files?.maxUploadBytes ?? PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        host.isDirectRoute(environmentId, files?.tailscalePeer),
      );
      if (attachment.sizeBytes > limit)
        throw new Error(fileAttachmentTooLargeMessage(attachment.name, limit));
    }
    // Native uploads to an origin that stopped accepting connections can hang without rejecting.
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let isRequested = false;
    const armStallCheck = () => {
      isRequested = true;
      clearTimeout(stallTimer);
      // oxlint-disable-next-line effecttsgo/global-timers -- restarted by a native callback
      stallTimer = setTimeout(() => {
        onTransportFailure();
        armStallCheck();
      }, UPLOAD_STALL_CHECK_MS);
    };
    let status: number;
    try {
      ({ status } = await host.send({
        attachment,
        url,
        contentType: wireMimeType(attachment),
        piece: null,
        signal,
        onRequest: armStallCheck,
        onSent: (sent, total) => {
          armStallCheck();
          if (total > 0) onProgress?.(sent / total);
        },
      }));
    } catch (cause) {
      if (signal.aborted || !isRequested) throw cause;
      // A file that exists but cannot be read fails the same way on every attempt.
      try {
        await host.assertReadable(attachment);
      } catch {
        throw cause;
      }
      onTransportFailure();
      // Native network failures come as localized text. Keep the send at the head of the outbox.
      throw new ConnectionTransientError({
        reason: "transport",
        detail: cause instanceof Error ? cause.message : String(cause),
        i18nMessage: [msg("Check the connection and try again.")],
      });
    } finally {
      clearTimeout(stallTimer);
    }
    if (status < 200 || status >= 300) {
      const detail =
        attachmentUploadAdvice(status) ??
        msg`Upload failed for '${{ name: attachment.name }}' (${{ status: String(status) }}).`;
      if (RETRYABLE_UPLOAD_STATUSES.has(status)) {
        throw new ConnectionTransientError({
          reason: "remote-unavailable",
          httpStatus: status,
          ...translatableDetail(detail),
        });
      }
      throw translatableError(detail);
    }
  }

  /**
   * Uploads one attachment and returns its uploaded id, reusing an earlier upload the server
   * still has. Interrupting it aborts the native transfer and deletes the pending upload it minted;
   * a failed transfer deletes it too. A file sent in pieces keeps them for the next try instead, until
   * `discardUnfinishedUpload`.
   */
  const uploadComposerAttachment = Effect.fn("uploadComposerAttachment")(function* (
    environmentId: EnvironmentId,
    attachment: A,
    onProgress?: (progress: number) => void,
  ) {
    yield* Effect.try({
      try: () => requireUploadAccess(environmentId),
      catch: attachmentUploadError,
    });
    if (
      attachment.uploadEnvironmentId === environmentId &&
      attachment.uploadedAttachmentId !== undefined
    ) {
      const verification = yield* verifyPersistedAttachmentUpload({
        registry: host.registry,
        createAssetUrl: host.createAssetUrl,
        environmentId,
        attachmentId: attachment.uploadedAttachmentId,
      });
      if (verification.status === "failed") {
        return yield* attachmentUploadError(verification.error);
      }
      if (verification.status === "verified") return attachment.uploadedAttachmentId;
    }
    yield* Effect.try({
      try: () => requireUploadAccess(environmentId),
      catch: attachmentUploadError,
    });
    if (host.httpBaseUrl(environmentId) === null) {
      return yield* attachmentUploadError(
        translatableError(msg("The environment is not connected.")),
      );
    }
    const checkHttpOrigin = () => {
      void runAtomCommand(host.registry, host.commands.checkHttpOrigin, environmentId, {
        reportFailure: false,
        reportDefect: false,
      });
    };
    // Resolve at transfer time; reconnects may change the base URL.
    const resolveUploadUrl = (relativeUrl: string) => {
      if (!canOperate(environmentId)) return null;
      const baseUrl = host.httpBaseUrl(environmentId);
      return baseUrl === null ? null : resolveAssetUrl(baseUrl, relativeUrl);
    };
    const upload = yield* Effect.try({
      try: () => attachmentUploadInput(attachment),
      catch: attachmentUploadError,
    });
    const files =
      !isComposerImageAttachment(attachment) && attachment.sizeBytes >= RESUMABLE_UPLOAD_MIN_BYTES
        ? yield* Effect.promise(() => host.fileCapability(environmentId))
        : undefined;
    if (files?.resumable === true && host.isFileBacked(attachment)) {
      const key = composerAttachmentUploadKey(environmentId, attachment.id);
      const show = (bytes: number) => onProgress?.(bytes / attachment.sizeBytes);
      const sent = yield* runResumableUpload({
        registry: host.registry,
        createUploadUrl: host.commands.createUploadUrl,
        environmentId,
        upload,
        resumeKey: attachment.id,
        pieceBytes: () =>
          host.isDirectRoute(environmentId, files.tailscalePeer) ? DIRECT_PIECE_BYTES : PIECE_BYTES,
        onMinted: (id) => unfinishedUploads.set(key, id),
        onProgress: show,
        onConnectionLost: checkHttpOrigin,
        resolveUploadUrl,
        sendPiece: (piece) =>
          Effect.tryPromise({
            try: (signal) =>
              sendPiece(attachment, piece, signal, (bytes) => show(piece.offset + bytes)),
            catch: attachmentUploadError,
          }),
      });
      if (sent.status === "uploaded") {
        unfinishedUploads.delete(key);
        return sent.attachmentId;
      }
      return yield* attachmentUploadError(sent.error);
    }
    const result = yield* runAttachmentUploadCycle({
      registry: host.registry,
      createUploadUrl: host.commands.createUploadUrl,
      remove: host.commands.remove,
      environmentId,
      upload,
      resolveUploadUrl,
      transport: (url) =>
        Effect.tryPromise({
          try: (signal) =>
            sendWhole(environmentId, attachment, url, signal, onProgress, checkHttpOrigin),
          catch: attachmentUploadError,
        }),
    });
    if (result.status === "uploaded") return result.attachmentId;
    if (result.attachmentId !== null) {
      yield* releaseCreatedUploadQuietly(environmentId, result.attachmentId);
    }
    return yield* attachmentUploadError(
      result.step === "resolve-url" && !canOperate(environmentId)
        ? translatableError(msg("This connection cannot upload attachments."))
        : result.error instanceof Error
          ? result.error
          : translatableError(msg`Upload failed for '${{ name: attachment.name }}'.`),
    );
  });

  /** A send's upload: joins the composer's running one, and checks one that finished earlier. */
  const uploadForSend = Effect.fn("ComposerAttachments.uploadForSend")(function* <
    Request extends { readonly environmentId: EnvironmentId; readonly attachment: A },
  >(
    uploads: Pick<
      ReturnType<typeof createAttachmentUploadRegistry<Request>>,
      "status" | "upload" | "restart"
    >,
    request: Request,
  ) {
    const { environmentId } = request;
    const key = composerAttachmentUploadKey(environmentId, request.attachment.id);
    // An upload that finished earlier can outlive the server's pending-upload sweep.
    const finishedEarlier = uploads.status(key)?.status === "ready";
    const uploadedId = yield* uploads.upload(request);
    if (!finishedEarlier) return uploadedId;
    const verification = yield* verifyPersistedAttachmentUpload({
      registry: host.registry,
      createAssetUrl: host.createAssetUrl,
      environmentId,
      attachmentId: uploadedId,
    });
    if (verification.status === "verified") return uploadedId;
    if (verification.status === "failed") return yield* attachmentUploadError(verification.error);
    // Starting over verifies the saved id again and uploads the bytes when it is gone.
    uploads.restart(key);
    return yield* uploads.upload(request);
  });

  return {
    requireUploadAccess,
    releasePendingAttachmentUploads,
    discardUnfinishedUpload,
    uploadComposerAttachment,
    uploadForSend,
  };
}

export interface PreparedTurnAttachments<A extends ComposerAttachment> {
  readonly status: "ready";
  readonly attachments: ReadonlyArray<UploadedComposerAttachment>;
  readonly draftAttachments: ReadonlyArray<A>;
  readonly pendingAttachmentIds: ReadonlyArray<string>;
}

export type PrepareTurnAttachmentsResult<A extends ComposerAttachment> =
  | PreparedTurnAttachments<A>
  | { readonly status: "abandoned" };

/**
 * Turns a message's attachments into wire references. `uploadAttachment` is the shared upload
 * registry, so a send joins an upload the composer already started; interrupting this stops
 * waiting without cancelling that shared upload. persistUploadedReferences runs only for new
 * uploaded ids; save them to their owner so crash retries reuse bytes.
 */
export const prepareTurnAttachments = Effect.fn("prepareTurnAttachments")(function* <
  A extends ComposerAttachment,
>(input: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<A>;
  readonly supportsImageUploads?: boolean;
  readonly requireUploadAccess: (environmentId: EnvironmentId) => void;
  /** For servers that take images only inside the message. */
  readonly readImageDataUrl: (attachment: A) => Promise<string>;
  readonly uploadAttachment: (attachment: A) => Effect.Effect<string, AttachmentUploadError>;
  readonly persistUploadedReferences?: (
    draftAttachments: ReadonlyArray<A>,
  ) => Effect.Effect<"persisted" | "abandon">;
}): Effect.fn.Return<PrepareTurnAttachmentsResult<A>, AttachmentUploadError> {
  const { environmentId } = input;
  const inlineImages = (attachments: ReadonlyArray<A>) =>
    Effect.forEach(
      attachments.filter((attachment) => attachment.type === "image"),
      (attachment) =>
        Effect.tryPromise({
          try: () => input.readImageDataUrl(attachment),
          catch: attachmentUploadError,
        }).pipe(
          Effect.map((dataUrl): UploadChatImageAttachment => ({
            type: "image",
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            dataUrl,
          })),
        ),
      { concurrency: "unbounded" },
    );
  const files = input.attachments.filter((attachment) => attachment.type === "file");
  if (input.attachments.length === 0 || (files.length === 0 && !input.supportsImageUploads)) {
    return {
      status: "ready",
      attachments: yield* inlineImages(input.attachments),
      draftAttachments: input.attachments,
      pendingAttachmentIds: [],
    };
  }

  yield* Effect.try({
    try: () => input.requireUploadAccess(environmentId),
    catch: attachmentUploadError,
  });
  const upload = (
    attachment: A,
  ): Effect.Effect<ReadonlyArray<UploadedComposerAttachment>, AttachmentUploadError> =>
    attachment.type === "image" && !input.supportsImageUploads
      ? inlineImages([attachment])
      : Effect.map(input.uploadAttachment(attachment), (id) => [
          uploadedAttachmentReference(attachment, id),
        ]);
  // Joined all at once: an upload that ends while the send waits for another one is let go, and
  // a send that joined it only then would send its bytes again.
  const uploadedAttachments = (yield* Effect.forEach(input.attachments, upload, {
    concurrency: "unbounded",
  })).flat();
  const pendingAttachmentIds = uploadedAttachments.flatMap((uploaded) =>
    "dataUrl" in uploaded ? [] : [uploaded.id],
  );

  const draftAttachments = withUploadedAttachmentReferences({
    environmentId,
    attachments: input.attachments,
    uploadedAttachments,
  });
  const referencesChanged = draftAttachments.some(
    (attachment, index) => attachment !== input.attachments[index],
  );
  if (
    referencesChanged &&
    input.persistUploadedReferences &&
    (yield* input.persistUploadedReferences(draftAttachments)) === "abandon"
  ) {
    return { status: "abandoned" };
  }
  return {
    status: "ready",
    attachments: uploadedAttachments,
    draftAttachments,
    pendingAttachmentIds,
  };
});
