import {
  type AttachmentBytesRequest,
  type ComposerAttachment,
  createAttachmentTransfer,
} from "@t3tools/client-runtime/state/composer-attachment-transfer";
import { createAttachmentEnvironmentAtoms } from "@t3tools/client-runtime/state/attachments";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { fileTransfer, randomUUID, t3Platform } from "../platform/native.ts";
import { assetEnvironment } from "./assets.ts";
import type { DraftAttachment } from "./composerAttachments.ts";
import { appAtomRegistry } from "./registry.ts";
import {
  environmentSession,
  readDirectUploadRoute,
  readEnvironmentScope,
  serverEnvironment,
} from "./server.ts";

/** A draft attachment as the shared uploads see it; `path` finds its bytes. */
export type TransferAttachment = ComposerAttachment & { readonly path: string };

export function transferAttachment(attachment: DraftAttachment): TransferAttachment {
  const { kind, ...fields } = attachment;
  return { ...fields, type: kind === "image" ? "image" : "file" };
}

export function readHttpBaseUrl(environmentId: EnvironmentId): string | undefined {
  return Option.getOrUndefined(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  )?.httpBaseUrl;
}

async function send(request: AttachmentBytesRequest<TransferAttachment>) {
  const { attachment, contentType, piece, signal, url } = request;
  if (signal.aborted) throw new Error("Upload cancelled.");
  const id = randomUUID();
  const isIos = Platform.OS === "ios";
  const cancel = () => (isIos ? fileTransfer().cancel(id) : t3Platform().cancelUpload(id));
  signal.addEventListener("abort", cancel);
  try {
    if (isIos) {
      return await fileTransfer().upload(
        id,
        url,
        attachment.path,
        contentType,
        piece?.offset ?? 0,
        piece?.length,
        request.onRequest,
        request.onSent,
      );
    }
    request.onRequest();
    const status = await t3Platform().uploadCacheFile(
      id,
      url,
      attachment.path,
      contentType,
      (fraction) => request.onSent(fraction, 1),
    );
    return { status, body: "" };
  } catch (cause) {
    // Native rejections carry the platform's full error dump (NSError userInfo, stack traces).
    throw new Error(
      m(msg`Could not upload '${{ name: attachment.name }}'. Check the connection and retry.`),
      { cause },
    );
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

const isReadable = async ({ path }: TransferAttachment) =>
  Platform.OS === "ios"
    ? fileTransfer().isReadable(path)
    : (await t3Platform().cacheFilesSize(path)) > 0;

const attachmentCommands = createAttachmentEnvironmentAtoms(connectionAtomRuntime);

export const { discardUnfinishedUpload, uploadComposerAttachment, uploadForSend } =
  createAttachmentTransfer<TransferAttachment>({
    get registry() {
      return appAtomRegistry;
    },
    commands: attachmentCommands,
    get createAssetUrl() {
      return assetEnvironment.createUrl;
    },
    hasScope: (environmentId, scope) => readEnvironmentScope(environmentId, scope),
    httpBaseUrl: (environmentId) => readHttpBaseUrl(environmentId) ?? null,
    isDirectRoute: (environmentId, tailscalePeer) =>
      readDirectUploadRoute(environmentId, tailscalePeer),
    fileCapability: async (environmentId) =>
      appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment
        .capabilities.fileAttachments,
    // Android sends a file only in one request.
    isFileBacked: () => Platform.OS === "ios",
    send,
    assertReadable: async (attachment) => {
      if (await isReadable(attachment)) return;
      throw new Error(m(msg`Could not read '${{ name: attachment.name }}'.`));
    },
  });
