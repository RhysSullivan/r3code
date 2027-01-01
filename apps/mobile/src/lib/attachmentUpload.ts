import {
  type AttachmentBytesRequest,
  createAttachmentTransfer,
  type PreparedTurnAttachments as SharedPreparedTurnAttachments,
  type PrepareTurnAttachmentsResult as SharedPrepareTurnAttachmentsResult,
  prepareTurnAttachments as prepareSharedTurnAttachments,
  type UploadedComposerAttachment,
  withUploadedAttachmentReferences,
} from "@t3tools/client-runtime/state/composer-attachment-transfer";
import * as Option from "effect/Option";

import { appAtomRegistry } from "../state/atom-registry";
import { assetEnvironment } from "../state/assets";
import { attachmentEnvironment } from "../state/attachments";
import { environmentSession, readEnvironmentScope, readDirectUploadRoute } from "../state/session";
import { resolveOwnedComposerAttachmentFileUri } from "@t3tools/client-runtime/state/composer-attachment-files";
import { retainComposerAttachmentFileForPreview } from "./composerAttachmentPreviewRetention";
import { isFileBackedComposerAttachment, type DraftComposerAttachment } from "./composerImages";
import { uuidv4 } from "./uuid";

export type UploadedMobileAttachment = UploadedComposerAttachment;
export type PreparedTurnAttachments = SharedPreparedTurnAttachments<DraftComposerAttachment>;
export type PrepareTurnAttachmentsResult =
  SharedPrepareTurnAttachmentsResult<DraftComposerAttachment>;

export const withUploadedMobileAttachmentReferences =
  withUploadedAttachmentReferences<DraftComposerAttachment>;

const inlineDataUrl = (attachment: DraftComposerAttachment) =>
  attachment.type === "image" ? attachment.dataUrl : undefined;

const noLongerAvailable = (attachment: DraftComposerAttachment) =>
  new Error(`'${attachment.name}' is no longer available. Attach the image again.`);

async function openAttachmentFile(fileUri: string) {
  const { File, Paths } = await import("expo-file-system");
  return new File(resolveOwnedComposerAttachmentFileUri(fileUri, Paths.document.uri) ?? fileUri);
}

async function composerImageAttachmentDataUrl(
  attachment: DraftComposerAttachment,
): Promise<string> {
  const dataUrl = inlineDataUrl(attachment);
  if (dataUrl !== undefined) return dataUrl;
  if (!isFileBackedComposerAttachment(attachment)) throw noLongerAvailable(attachment);
  const release = retainComposerAttachmentFileForPreview(attachment);
  try {
    const base64 = await (await openAttachmentFile(attachment.fileUri)).base64();
    return `data:${attachment.mimeType};base64,${base64}`;
  } finally {
    release();
  }
}

const PIECE_COPY_BYTES = 4 * 1024 * 1024;
const PIECE_FILE_PREFIX = "t3-upload-piece-";
let removedPieces: Promise<void> | undefined;

/** An app that ended while it sent a piece left the piece's file behind. */
function removePiecesOfEndedApp(): Promise<void> {
  removedPieces ??= import("expo-file-system").then(({ Directory, Paths }) => {
    for (const entry of new Directory(Paths.cache).list()) {
      if (entry.name.startsWith(PIECE_FILE_PREFIX)) entry.delete();
    }
  });
  return removedPieces.catch(() => undefined);
}

/** The request's body as a file: the attachment's own, or a copy to delete afterwards. */
async function attachmentBody(request: AttachmentBytesRequest<DraftComposerAttachment>) {
  const { File, FileMode, Paths } = await import("expo-file-system");
  const { attachment, piece, signal } = request;
  const { fileUri } = attachment;
  if (fileUri === undefined) {
    const dataUrl = inlineDataUrl(attachment);
    if (dataUrl === undefined) throw noLongerAvailable(attachment);
    const file = new File(Paths.cache, `t3-upload-${uuidv4()}`);
    return {
      file,
      isCopy: true,
      write: async () => {
        file.create();
        await file.write(dataUrl.slice(dataUrl.indexOf(",") + 1), { encoding: "base64" });
      },
    };
  }
  const source = await openAttachmentFile(fileUri);
  if (piece === null) return { file: source, isCopy: false, write: async () => {} };
  await removePiecesOfEndedApp();
  // One per request: an interrupted one still cleans up while the next is on its way.
  const file = new File(Paths.cache, `${PIECE_FILE_PREFIX}${uuidv4()}`);
  return {
    file,
    isCopy: true,
    write: async () => {
      file.create({ overwrite: true });
      const from = source.open(FileMode.ReadOnly);
      const to = file.open(FileMode.WriteOnly);
      try {
        from.offset = piece.offset;
        for (let copied = 0; copied < piece.length;) {
          if (signal.aborted) throw new Error("Upload cancelled.");
          const chunk = await from.readBytes(Math.min(PIECE_COPY_BYTES, piece.length - copied));
          if (chunk.byteLength === 0) {
            throw new Error(`'${attachment.name}' changed while it was uploading.`);
          }
          await to.writeBytes(chunk);
          copied += chunk.byteLength;
        }
      } finally {
        from.close();
        to.close();
      }
    },
  };
}

async function sendAttachmentBytes(request: AttachmentBytesRequest<DraftComposerAttachment>) {
  const { UploadType } = await import("expo-file-system");
  const { file, isCopy, write } = await attachmentBody(request);
  try {
    await write();
    if (request.signal.aborted) throw new Error("Upload cancelled.");
    request.onRequest();
    return await file.upload(request.url, {
      httpMethod: "POST",
      uploadType: UploadType.BINARY_CONTENT,
      headers: { "Content-Type": request.contentType },
      signal: request.signal,
      // Native events carry Int64 counts, which expo-modules-jsi delivers as BigInt despite the `number` type.
      onProgress: ({ bytesSent, totalBytes }) =>
        request.onSent(Number(bytesSent), Number(totalBytes)),
    });
  } finally {
    if (isCopy && file.exists) file.delete();
  }
}

const transfer = createAttachmentTransfer<DraftComposerAttachment>({
  get registry() {
    return appAtomRegistry;
  },
  get commands() {
    return attachmentEnvironment;
  },
  get createAssetUrl() {
    return assetEnvironment.createUrl;
  },
  hasScope: (environmentId, scope) => readEnvironmentScope(environmentId, scope),
  httpBaseUrl: (environmentId) =>
    Option.getOrNull(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
    )?.httpBaseUrl ?? null,
  isDirectRoute: (environmentId, tailscalePeer) =>
    readDirectUploadRoute(environmentId, tailscalePeer),
  fileCapability: async (environmentId) => {
    const { serverEnvironment } = await import("../state/server");
    return appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment
      .capabilities.fileAttachments;
  },
  isFileBacked: isFileBackedComposerAttachment,
  send: sendAttachmentBytes,
  assertReadable: async (attachment) => {
    if (attachment.fileUri === undefined) return;
    const { FileMode } = await import("expo-file-system");
    const file = await openAttachmentFile(attachment.fileUri);
    if (!file.exists) throw new Error(`'${attachment.name}' is no longer available.`);
    file.open(FileMode.ReadOnly).close();
  },
});

export const {
  releasePendingAttachmentUploads,
  discardUnfinishedUpload,
  uploadComposerAttachment,
  uploadForSend: uploadComposerAttachmentForSend,
} = transfer;

export const prepareTurnAttachments = (
  input: Omit<
    Parameters<typeof prepareSharedTurnAttachments<DraftComposerAttachment>>[0],
    "requireUploadAccess" | "readImageDataUrl"
  >,
) =>
  prepareSharedTurnAttachments({
    ...input,
    requireUploadAccess: transfer.requireUploadAccess,
    readImageDataUrl: composerImageAttachmentDataUrl,
  });
