import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { decodeUndeclaredUtf8Html } from "@t3tools/client-runtime/file-preview";
import { IMAGE_ATTACHMENT_MAX_EDGE } from "@t3tools/client-runtime/image-attachment-size";
import {
  ATTACHMENT_UPLOADS_PER_ENVIRONMENT,
  attachmentUploadError,
  type AttachmentUploadStatus,
  createAttachmentUploadRegistry,
} from "@t3tools/client-runtime/state/attachment-uploads";
import {
  type AttachmentAddition,
  beginAttachmentAddition,
  clampFileAttachmentUploadBytes,
  endAttachmentAddition,
  fileAttachmentTooLargeMessage,
  insertInAddedOrder,
  serverFileAttachmentLimit,
  takesLargeImagesAsFiles,
} from "@t3tools/client-runtime/state/attachments";
import {
  canUploadComposerAttachment,
  composerAttachmentUploadKey,
  uploadedAttachmentReference,
} from "@t3tools/client-runtime/state/composer-attachment-transfer";
import { nextPastedTextFileName } from "@t3tools/client-runtime/text-paste";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import {
  encodeSpeechWav,
  m4aRecordingName,
  type SelectableAudioModel,
  voiceMessageDuration,
} from "@t3tools/shared/speech";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatFileAttachment,
  type ChatImageAttachment,
  type PastedTextAttachmentSource,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  UNLIMITED_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { ServerConfig } from "@t3tools/contracts/server";
import { T3UIKit, type PickedAttachment } from "app-t3uikit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { clearWhenEnvironmentRemoved } from "../connection/environmentOwnedData.ts";
import { type MessageResolver, m as mNow } from "../i18n/messages.ts";
import { randomUUID, t3Platform } from "../platform/native.ts";
import { showAlert, showCameraError } from "../ui/uikit.ts";
import { discardDownload, downloadToFile } from "../features/files/fileDownloads.ts";
import { refreshAssetUrl } from "./assets.ts";
import { discardAttachmentFiles, retainAttachmentFile } from "./attachmentCache.ts";
import {
  discardUnfinishedUpload,
  readHttpBaseUrl,
  type TransferAttachment,
  transferAttachment,
  uploadComposerAttachment,
  uploadForSend,
} from "./attachmentTransfer.ts";
import {
  existingDraftFilesAtom,
  scheduleSave,
  readComposerDraft,
  setNewChatTarget,
} from "./composerDrafts.ts";
import { environmentPresentations } from "./environments.ts";
import { cancelHeldSend } from "./heldSend.ts";
import { readPreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentSession, serverEnvironment, sessionHasScope } from "./server.ts";

/** A picked photo, video or file waiting in a composer, copied into the app's cache. */
export type DraftAttachment = PickedAttachment & {
  readonly id: string;
  readonly kind: "image" | "video" | "file";
  readonly source?: PastedTextAttachmentSource;
  readonly uploadedAttachmentId?: string;
  readonly uploadEnvironmentId?: EnvironmentId;
};

type Draft = {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<DraftAttachment>;
};
type UploadRequest = {
  readonly environmentId: EnvironmentId;
  readonly attachment: TransferAttachment;
};
export interface UploadedAttachment {
  readonly attachmentId: string;
  readonly uploadedAttachmentId: string;
  readonly uploadEnvironmentId: EnvironmentId;
}

const EMPTY: ReadonlyArray<DraftAttachment> = [];
const draftsAtom = existingDraftFilesAtom;
/** The outbox's unsent chats. Their uploads are held like a draft's, so a retry joins them. */
export const unsentAttachmentsAtom = Atom.make<ReadonlyArray<Draft>>([]).pipe(Atom.keepAlive);
export const draftAttachmentKeysAtom = Atom.map(draftsAtom, Object.keys);
export const draftAttachmentsAtom = Atom.family((key: string) =>
  Atom.map(draftsAtom, (drafts) => drafts[key]?.attachments ?? EMPTY),
);
interface PendingImport {
  readonly id: symbol;
  readonly key: string;
  /** Set once the import moved to another draft. */
  readonly movedTo?: EnvironmentId;
  /** What it brings in; "other" work edits the draft it started in and never leaves it. */
  readonly kind: "paste" | "pick" | "other";
}
// A canceled edit and its replacement can use the same key while native copies are still running.
const pendingImportsAtom = Atom.make<ReadonlyArray<PendingImport>>([]).pipe(Atom.keepAlive);
/** Drafts with files still being imported, which hold nothing yet but follow a moved thread. */
export const attachmentImportKeysAtom = Atom.map(pendingImportsAtom, (imports) =>
  imports.flatMap(({ key, kind }) => (kind === "other" ? [] : [key])),
);
export const draftImportsPendingAtom = Atom.family((key: string) =>
  Atom.map(pendingImportsAtom, (imports) => imports.some((pending) => pending.key === key)),
);

/** The draft an import's result belongs in now; null once that draft was discarded. */
interface ImportTarget<Input extends { readonly environmentId?: EnvironmentId }> {
  readonly key: string;
  readonly environmentId: Input["environmentId"] | EnvironmentId;
  /** Limits that counted a queued message's own attachments no longer apply. */
  readonly moved: boolean;
}

// A picker can dismiss before its files have been copied into the draft.
function trackImport<
  Input extends { readonly key: string; readonly environmentId?: EnvironmentId },
  Result,
>(
  kind: PendingImport["kind"],
  run: (
    input: Input,
    readTarget: () => ImportTarget<Input> | null,
    addition: AttachmentAddition,
  ) => Promise<Result>,
) {
  return async (input: Input) => {
    const id = Symbol();
    // What joins a draft while this import runs was added after it, so it goes behind it.
    const addition = beginAttachmentAddition();
    appAtomRegistry.update(pendingImportsAtom, (imports) => [
      ...imports,
      { id, key: input.key, kind },
    ]);
    try {
      return await run(
        input,
        () => {
          const pending = appAtomRegistry.get(pendingImportsAtom).find((other) => other.id === id);
          return pending === undefined
            ? null
            : {
                key: pending.key,
                environmentId: pending.movedTo ?? input.environmentId,
                moved: pending.movedTo !== undefined,
              };
        },
        addition,
      );
    } finally {
      endAttachmentAddition(addition);
      appAtomRegistry.update(pendingImportsAtom, (imports) =>
        imports.filter((other) => other.id !== id),
      );
    }
  };
}

function cancelDraftImports(key: string): void {
  appAtomRegistry.update(pendingImportsAtom, (imports) =>
    imports.filter((pending) => pending.key !== key),
  );
}

/** Sends attachments still being imported into `from` to `to`, and cancels its other work. */
export function moveDraftImports(from: string, to: string, environmentId: EnvironmentId): void {
  appAtomRegistry.update(pendingImportsAtom, (imports) =>
    imports.flatMap((pending) =>
      pending.key !== from
        ? [pending]
        : pending.kind === "other"
          ? []
          : [{ ...pending, key: to, movedTo: environmentId }],
    ),
  );
}

/** Says what did not join the draft, before the import releases a send that waits for it. */
function reportImportProblem(key: string, title: string, message: string): void {
  cancelHeldSend(key);
  void showAlert(title, message);
}

/** Holds the draft's send until `run` settles, like an attachment import. */
export function trackDraftImport<Result>(key: string, run: () => Promise<Result>) {
  return trackImport("other", run)({ key });
}

export function useDraftImportsPending(key: string): boolean {
  return useAtomValue(draftImportsPendingAtom(key));
}

export function draftImportsPending(key: string): boolean {
  return appAtomRegistry.get(draftImportsPendingAtom(key));
}

/** Unlike a pick, which may still be an open picker with nothing chosen, a paste is content. */
export function draftPastePending(key: string): boolean {
  return appAtomRegistry
    .get(pendingImportsAtom)
    .some((pending) => pending.key === key && pending.kind === "paste");
}

const uploadStatusesAtom = Atom.make<Readonly<Record<string, AttachmentUploadStatus>>>({}).pipe(
  Atom.keepAlive,
);
const uploadStatusAtom = Atom.family((key: string) =>
  Atom.map(uploadStatusesAtom, (statuses) => statuses[key]),
);

const uploadKey = composerAttachmentUploadKey;

export function useDraftAttachments(key: string): ReadonlyArray<DraftAttachment> {
  return useAtomValue(draftAttachmentsAtom(key));
}

export function useAttachmentUploadStatus(
  environmentId: EnvironmentId,
  attachmentId: string,
): AttachmentUploadStatus | undefined {
  return useAtomValue(uploadStatusAtom(uploadKey(environmentId, attachmentId)));
}

/** The largest file this app sends to a server: Android sends it in one request. */
const fileUploadLimit = (maxUploadBytes: number) =>
  Platform.OS === "ios" ? maxUploadBytes : clampFileAttachmentUploadBytes(maxUploadBytes);

type UploadConfig = Pick<ServerConfig, "environment"> | null;

function canUpload(attachment: DraftAttachment, config: UploadConfig): boolean {
  const files = config?.environment.capabilities.fileAttachments;
  return (
    canUploadComposerAttachment(transferAttachment(attachment), config) &&
    (attachment.kind === "image" ||
      (files !== undefined && attachment.sizeBytes <= fileUploadLimit(files.maxUploadBytes)))
  );
}

// Draft and unsent attachments upload as soon as their environment is connected and operable,
// like apps/mobile's composer upload worker; a send joins the running upload.
const uploadRequestsAtom = Atom.make((get) => {
  const disconnected = new Set<EnvironmentId>();
  // An unsent chat's send checks the uploads it already has.
  const unsent = get(unsentAttachmentsAtom).map(({ environmentId, attachments }) => ({
    environmentId,
    attachments: attachments.filter((attachment) => attachment.uploadedAttachmentId === undefined),
  }));
  const drafts = [...Object.values(get(draftsAtom)), ...unsent];
  const requests = drafts.flatMap(({ environmentId, attachments }): UploadRequest[] => {
    // The session and prepared connection outlive a dropped socket (Android closes it while a
    // system picker covers the app), and an upload started before the reconnect fails to mint.
    const config = get(serverEnvironment.configValueAtom(environmentId));
    const connected =
      config !== null &&
      get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected" &&
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationOperateScope,
      ) &&
      Option.isSome(get(environmentSession.preparedConnectionValueAtom(environmentId)));
    if (!connected) disconnected.add(environmentId);
    return attachments
      .filter((attachment) => !connected || canUpload(attachment, config))
      .map((attachment) => ({ environmentId, attachment: transferAttachment(attachment) }));
  });
  return { requests, disconnected };
}).pipe(Atom.withLabel("nitro:composer-attachment-upload-requests"));

let recordUnsentUpload: (uploaded: UploadedAttachment) => Promise<void> = async () => {};

/** The outbox says how it saves an upload that finished for one of its chats. */
export function onUnsentAttachmentUploaded(record: typeof recordUnsentUpload): void {
  recordUnsentUpload = record;
}

/** Adds a finished upload's id to the attachment it belongs to; null when none does. */
export function withUploadedAttachment(
  attachments: ReadonlyArray<DraftAttachment>,
  { attachmentId, uploadedAttachmentId, uploadEnvironmentId }: UploadedAttachment,
): ReadonlyArray<DraftAttachment> | null {
  const awaits = (attachment: DraftAttachment) =>
    attachment.id === attachmentId && attachment.uploadedAttachmentId !== uploadedAttachmentId;
  if (!attachments.some(awaits)) return null;
  return attachments.map((attachment) =>
    awaits(attachment) ? { ...attachment, uploadedAttachmentId, uploadEnvironmentId } : attachment,
  );
}

/** Saves a finished upload's id on every draft and unsent chat that holds the attachment. */
const recordUpload = (request: UploadRequest, uploadedAttachmentId: string) =>
  Effect.tryPromise({
    try: async () => {
      const { environmentId } = request;
      const uploaded = {
        attachmentId: request.attachment.id,
        uploadedAttachmentId,
        uploadEnvironmentId: environmentId,
      };
      // First, because it waits: a changed draft asks for this upload again, which must have begun.
      await recordUnsentUpload(uploaded);
      for (const [key, draft] of Object.entries(appAtomRegistry.get(draftsAtom))) {
        if (draft.environmentId !== environmentId) continue;
        const attachments = withUploadedAttachment(draft.attachments, uploaded);
        if (attachments !== null) setDraft(key, environmentId, attachments);
      }
    },
    catch: attachmentUploadError,
  });

// Files of sends on their way from the draft to the outbox. Neither holds them, but the send does.
const handovers = new Set<ReadonlySet<string>>();

const isAttachmentHeld = (attachmentId: string) =>
  [...handovers].some((ids) => ids.has(attachmentId)) ||
  [
    ...Object.values(appAtomRegistry.get(draftsAtom)),
    ...appAtomRegistry.get(unsentAttachmentsAtom),
  ].some((draft) => draft.attachments.some((attachment) => attachment.id === attachmentId));

let registry: ReturnType<typeof createRegistry> | null = null;
function createRegistry() {
  const uploads = createAttachmentUploadRegistry<UploadRequest>({
    key: (request) => uploadKey(request.environmentId, request.attachment.id),
    environmentId: (request) => request.environmentId,
    // Android's uploader waits only 10 seconds for an answer. On a slow line, several photos at
    // once take longer than that, and none of them ever counts as uploaded.
    concurrencyPerEnvironment: Platform.OS === "ios" ? ATTACHMENT_UPLOADS_PER_ENVIRONMENT : 1,
    address: ({ environmentId }) => readHttpBaseUrl(environmentId),
    // The file stays on disk while its upload reads it, even if its draft lets go meanwhile.
    upload: ({ environmentId, attachment }, reportProgress) =>
      Effect.acquireUseRelease(
        Effect.sync(() => retainAttachmentFile(attachment)),
        () => uploadComposerAttachment(environmentId, attachment, reportProgress),
        (release) => Effect.sync(release),
      ),
    onUploaded: recordUpload,
    // Also called when a server is switched off, and then its pieces wait for it.
    onAbandoned: ({ environmentId, attachment }) => {
      if (!isAttachmentHeld(attachment.id)) discardUnfinishedUpload(environmentId, attachment.id);
    },
    onChange: (statuses) => appAtomRegistry.set(uploadStatusesAtom, statuses),
  });
  appAtomRegistry.subscribe(
    uploadRequestsAtom,
    ({ requests, disconnected }) => uploads.sync(requests, disconnected),
    { immediate: true },
  );
  return uploads;
}
function uploads() {
  registry ??= createRegistry();
  return registry;
}

export function retryAttachmentUpload(environmentId: EnvironmentId, attachmentId: string): void {
  uploads().retry(uploadKey(environmentId, attachmentId));
}

/**
 * Uploads what the restored drafts and waiting messages hold, from where the ended app stopped.
 * Call once at app start.
 */
export function startAttachmentUploads(): void {
  uploads();
}

function setLiveDraft(
  key: string,
  environmentId: EnvironmentId,
  attachments: ReadonlyArray<DraftAttachment>,
) {
  uploads();
  scheduleSave();
  const { [key]: _previous, ...rest } = appAtomRegistry.get(draftsAtom);
  appAtomRegistry.set(
    draftsAtom,
    attachments.length === 0 ? rest : { ...rest, [key]: { environmentId, attachments } },
  );
}

function setDraft(
  key: string,
  environmentId: EnvironmentId,
  attachments: ReadonlyArray<DraftAttachment>,
) {
  setLiveDraft(key, environmentId, attachments);
  // An unsent new chat saves its files with its picks, including imports that finish after it closed.
  const { newChat, newChatPicks } = readComposerDraft(key);
  if (newChat && newChatPicks) setNewChatTarget(newChat, { ...newChatPicks, attachments });
}

export function readDraftAttachments(key: string): ReadonlyArray<DraftAttachment> {
  return appAtomRegistry.get(draftsAtom)[key]?.attachments ?? EMPTY;
}

export function removeDraftAttachment(key: string, environmentId: EnvironmentId, id: string): void {
  const attachments = readDraftAttachments(key);
  setDraft(
    key,
    environmentId,
    attachments.filter((attachment) => attachment.id !== id),
  );
  discardAttachmentFiles(attachments.filter((attachment) => attachment.id === id));
}

export function clearDraftAttachments(key: string, environmentId: EnvironmentId): void {
  cancelDraftImports(key);
  const attachments = readDraftAttachments(key);
  setDraft(key, environmentId, EMPTY);
  discardAttachmentFiles(attachments);
}

// A removed environment's draft attachments and their files go with it.
clearWhenEnvironmentRemoved(async (environmentId) => {
  for (const [key, draft] of Object.entries(appAtomRegistry.get(draftsAtom))) {
    if (draft.environmentId === environmentId) clearDraftAttachments(key, environmentId);
  }
});

/** Moves `from`'s attachments, and those still being imported, behind `to`'s, keeping their files and uploads. */
export function moveDraftAttachments(from: string, to: string, environmentId: EnvironmentId): void {
  moveDraftImports(from, to, environmentId);
  const attachments = readDraftAttachments(from);
  if (attachments.length === 0) return;
  setDraft(to, environmentId, [...readDraftAttachments(to), ...attachments]);
  setDraft(from, environmentId, EMPTY);
}

/** Puts attachments back in the draft ahead of any picked since, e.g. after a failed send. */
export function restoreDraftAttachments(
  key: string,
  environmentId: EnvironmentId,
  attachments: ReadonlyArray<DraftAttachment>,
): void {
  const ids = new Set(attachments.map((attachment) => attachment.id));
  setDraft(key, environmentId, [
    ...attachments,
    ...readDraftAttachments(key).filter((attachment) => !ids.has(attachment.id)),
  ]);
}

/**
 * Takes `attachments` out of the draft for a send, keeping their uploads until `release`, so a
 * failed send puts them back ({@linkcode restoreDraftAttachments}) without uploading again.
 */
export function takeDraftAttachments(
  key: string,
  environmentId: EnvironmentId,
  attachments: ReadonlyArray<DraftAttachment>,
): () => void {
  const releases = attachments.map((attachment) =>
    uploads().hold({ environmentId, attachment: transferAttachment(attachment) }),
  );
  const ids = new Set(attachments.map((attachment) => attachment.id));
  handovers.add(ids);
  // Keep the saved files until the outbox write succeeds and resetNewChat retires the draft.
  setLiveDraft(
    key,
    environmentId,
    readDraftAttachments(key).filter((attachment) => !ids.has(attachment.id)),
  );
  // A failed send releases before it restores, so let go only once the restored draft holds them.
  return () =>
    queueMicrotask(() => {
      for (const release of releases) release();
      handovers.delete(ids);
      for (const id of ids) if (!isAttachmentHeld(id)) discardUnfinishedUpload(environmentId, id);
    });
}

/** apps/mobile's composerAttachmentUploadBlockReason: a failed upload blocks send until retried. */
export function attachmentSendBlockReason(
  environmentId: EnvironmentId,
  attachments: ReadonlyArray<{ readonly id: string }>,
  statuses: Readonly<Record<string, AttachmentUploadStatus>>,
  resolve: MessageResolver = mNow,
): string | null {
  if (attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return resolve(
      msg`Remove attachments until there are at most ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }}.`,
    );
  }
  const failed = attachments.flatMap(({ id }) => {
    const status = statuses[uploadKey(environmentId, id)];
    return status?.status === "failed" ? [status] : [];
  });
  if (failed.length === 0) return null;
  // The server has no room, so a retry alone won't help.
  return (
    failed.find((status) => status.noRoom)?.reason ??
    resolve(msg("Retry or remove the failed attachment"))
  );
}

/** Whether every file of the draft is on its server. */
export const attachmentsUploadedAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const draft = get(draftsAtom)[key];
    const statuses = get(uploadStatusesAtom);
    return (
      draft === undefined ||
      draft.attachments.every(
        ({ id }) => statuses[uploadKey(draft.environmentId, id)]?.status === "ready",
      )
    );
  }),
);

export function useAttachmentUploadStatuses() {
  return useAtomValue(uploadStatusesAtom);
}

const isConnectionTransientError = Schema.is(ConnectionTransientError);

/** Uploads the attachments and resolves their message references in order, or an error to show. */
export async function uploadAttachmentsForSend(
  environmentId: EnvironmentId,
  attachments: ReadonlyArray<DraftAttachment>,
  signal?: AbortSignal,
): Promise<
  | {
      readonly _tag: "Ready";
      readonly references: ReadonlyArray<ChatImageAttachment | ChatFileAttachment>;
    }
  | { readonly _tag: "Failed"; readonly message: string; readonly temporary: boolean }
> {
  if (attachments.length === 0) return { _tag: "Ready", references: [] };
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  const unsupported = attachments.find((attachment) => !canUpload(attachment, config));
  if (unsupported !== undefined) {
    return {
      _tag: "Failed",
      temporary: false,
      message:
        unsupported.kind === "image"
          ? mNow(msg("This server does not support image uploads."))
          : mNow(msg("This server does not support file attachments.")),
    };
  }
  return Effect.runPromise(
    Effect.forEach(
      attachments,
      (draftAttachment) => {
        const attachment = transferAttachment(draftAttachment);
        return uploadForSend(uploads(), { environmentId, attachment }).pipe(
          Effect.map((id) => uploadedAttachmentReference(attachment, id)),
        );
      },
      // Joined all at once, so none is let go and starts over while the send waits for another.
      { concurrency: "unbounded" },
    ).pipe(
      Effect.match({
        onSuccess: (references) => ({ _tag: "Ready" as const, references }),
        onFailure: (error) => ({
          _tag: "Failed" as const,
          message: errorDisplayMessage(error, mNow) ?? error.message,
          // Only a typed transient failure: native file errors carry the filename in their text.
          temporary: isConnectionTransientError(error.cause),
        }),
      }),
    ),
    { signal },
  );
}

let picker: T3UIKit | undefined;

/** Android stops copying a picked file at this size; iOS copies any. */
const MAX_IMPORT_BYTES =
  Platform.OS === "ios" ? UNLIMITED_FILE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES;

// Native T3UIKit treats non-positive maxImageEdge as 0 on iOS and falls back to 2048 on Android;
// 1,000,000 preserves original dimensions on both without changing the native bridge.
const UNBOUNDED_IMAGE_ATTACHMENT_MAX_EDGE = 1_000_000;

/** Opens the document picker for one file and reads it as text; null when cancelled. */
export async function pickTextFile(
  maxBytes: number,
  tooLarge: string,
): Promise<{ readonly name: string; readonly text: string } | null> {
  picker ??= new T3UIKit();
  const { attachments, failedNames } = await picker.pickDocuments(pickerOptions(1));
  try {
    const [file] = attachments;
    if (file === undefined) {
      if (failedNames.length === 0) return null;
      throw new Error(mNow(msg`Could not read '${{ name: failedNames[0] ?? "" }}'.`));
    }
    if (file.sizeBytes > maxBytes) throw new Error(tooLarge);
    // Not readCacheFile: it unpacks compressed files, which can be far larger than `maxBytes`.
    const bytes = await t3Platform().readCacheFileBytes(file.path);
    return { name: file.name, text: new TextDecoder().decode(new Uint8Array(bytes)) };
  } finally {
    discardAttachmentFiles(attachments);
  }
}

const MAX_PICKED_FILES = 100;

/** Several text files from the document picker. One that is not read says why. */
export async function pickTextFiles(maxBytes: number): Promise<
  ReadonlyArray<{
    readonly name: string;
    /** null when it could not be read. */
    readonly text: { readonly content: string } | "too-large" | null;
  }>
> {
  picker ??= new T3UIKit();
  const { attachments, failedNames } = await picker.pickDocuments(pickerOptions(MAX_PICKED_FILES));
  try {
    const files = [];
    for (const file of attachments) {
      if (file.sizeBytes > maxBytes) {
        files.push({ name: file.name, text: "too-large" as const });
        continue;
      }
      const bytes = await t3Platform()
        .readCacheFileBytes(file.path)
        .catch(() => null);
      const text =
        bytes === null ? null : { content: new TextDecoder().decode(new Uint8Array(bytes)) };
      files.push({ name: file.name, text });
    }
    return [...files, ...failedNames.map((name) => ({ name, text: null }))];
  } finally {
    discardAttachmentFiles(attachments);
  }
}

/**
 * Hands files from the document picker to `use` as they are, by their addresses. They are gone once
 * it is done.
 */
export async function withPickedFiles<Result>(
  multiple: boolean,
  use: (
    files: ReadonlyArray<{ readonly uri: string; readonly name: string; readonly type: string }>,
  ) => Promise<Result>,
): Promise<Result> {
  picker ??= new T3UIKit();
  const { attachments, failedNames } = await picker.pickDocuments({
    ...pickerOptions(multiple ? MAX_PICKED_FILES : 1),
    // A picture in none of these stays the file it is.
    imageMimeTypes: [],
  });
  const uris: string[] = [];
  try {
    const [failedName] = failedNames;
    if (failedName !== undefined) {
      throw new Error(mNow(msg`Could not read '${{ name: failedName }}'.`));
    }
    const files = [];
    for (const { path, name, mimeType } of attachments) {
      const uri = await t3Platform().copyCacheFile(path, `picked-files/${randomUUID()}`);
      uris.push(uri);
      files.push({ uri, name, type: mimeType });
    }
    return await use(files);
  } finally {
    discardAttachmentFiles(attachments);
    for (const uri of uris) {
      void t3Platform()
        .removeFileAtUri(uri)
        .catch(() => undefined);
    }
  }
}

function pickerOptions(selectionLimit: number, maxVideoBytes = 0, maxOriginalImageBytes = 0) {
  const includeVideos = maxVideoBytes > 0;
  return {
    selectionLimit,
    includeVideos,
    maxImageBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
    maxOriginalImageBytes,
    maxImageEdge: readPreferences().resizeImageAttachments
      ? IMAGE_ATTACHMENT_MAX_EDGE
      : UNBOUNDED_IMAGE_ATTACHMENT_MAX_EDGE,
    imageMimeTypes: [...PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES],
    maxVideoBytes,
    shutterLabel: includeVideos
      ? mNow(msg("Tap for a photo or hold to record video with sound"))
      : mNow(msg("Take Photo")),
    recordingLabel: mNow(msg("Recording video")),
    startVideoLabel: mNow(msg("Record video")),
    stopVideoLabel: mNow(msg("Stop recording video")),
  };
}

function readFileLimit(environmentId: EnvironmentId): number | null {
  return serverFileAttachmentLimit(
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)),
  );
}

/** The largest picture that goes to this server as it is; 0 where one over the limit has to shrink. */
function readOriginalImageLimit(environmentId: EnvironmentId): number {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  const maxUploadBytes = config?.environment.capabilities.fileAttachments?.maxUploadBytes;
  return maxUploadBytes !== undefined && takesLargeImagesAsFiles(maxUploadBytes)
    ? Math.min(fileUploadLimit(maxUploadBytes), MAX_IMPORT_BYTES)
    : 0;
}

/**
 * The server can't read HEIC and the like, so a large one comes with a converted copy. The copies
 * for which there is no room are dropped, as their originals are there.
 */
function withoutSurplusCopies(
  picked: ReadonlyArray<PickedAttachment>,
  room: number,
): ReadonlyArray<PickedAttachment> {
  const isCopy = (file: PickedAttachment) => file.kind === "converted";
  let copies = room - picked.filter((file) => !isCopy(file)).length;
  const dropped = picked.filter((file) => isCopy(file) && copies-- <= 0);
  discardAttachmentFiles(dropped);
  return picked.filter((file) => !dropped.includes(file));
}

function draftKind({ kind }: PickedAttachment): DraftAttachment["kind"] {
  if (kind === "image" || kind === "converted") return "image";
  return kind === "video" ? "video" : "file";
}

const ATTACHMENT_LIMIT_MESSAGE = msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`;

export async function addVoiceRecording(input: {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly driver: string | undefined;
  readonly durationMillis: number | undefined;
  readonly capabilities: object | undefined;
  readonly selectableModels: readonly SelectableAudioModel[];
  readonly decode: () => Promise<ArrayBuffer>;
  readonly signal: AbortSignal;
  readonly maxBytes: number;
  readonly existingCount: number;
}): Promise<void> {
  if (input.signal.aborted) return;
  // The recording has ended: what joins the draft while it is saved goes behind it.
  const addition = beginAttachmentAddition();
  try {
    await saveVoiceRecording(input, addition);
  } finally {
    endAttachmentAddition(addition);
  }
}

async function saveVoiceRecording(
  input: Parameters<typeof addVoiceRecording>[0],
  addition: AttachmentAddition,
): Promise<void> {
  const limit = fileUploadLimit(input.maxBytes);
  const name = m4aRecordingName(
    input.path,
    input.driver,
    input.durationMillis,
    Date.now(),
    input.capabilities,
    input.selectableModels,
  );
  const attachment = name
    ? await copyM4aRecording(input.path, name, limit)
    : await saveWavRecording(await input.decode(), limit);
  const existing = readDraftAttachments(input.key);
  if (
    input.signal.aborted ||
    existing.length + input.existingCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS
  ) {
    await t3Platform().removeCacheFiles(attachment.path);
    if (input.signal.aborted) return;
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: mNow(ATTACHMENT_LIMIT_MESSAGE),
    });
  }
  setDraft(input.key, input.environmentId, insertInAddedOrder(existing, [attachment], addition));
}

async function copyM4aRecording(
  path: string,
  name: string,
  limit: number,
): Promise<DraftAttachment> {
  picker ??= new T3UIKit();
  const [file] = (
    await picker.importAttachmentFiles([`file://${encodeURI(path)}`], pickerOptions(1))
  ).attachments;
  if (!file) {
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: mNow(msg("This recording couldn’t be read. Try recording again.")),
    });
  }
  if (file.sizeBytes > limit) {
    await t3Platform().removeCacheFiles(file.path);
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: fileAttachmentTooLargeMessage(mNow(msg("Audio")), limit, mNow),
    });
  }
  return { ...file, id: randomUUID(), kind: "file", name, mimeType: "audio/mp4" };
}

async function saveWavRecording(buffer: ArrayBuffer, limit: number): Promise<DraftAttachment> {
  const pcm = new Uint8Array(buffer);
  if (!pcm.length || pcm.length % 2) {
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: mNow(msg("This recording couldn’t be read. Try recording again.")),
    });
  }
  const wav = encodeSpeechWav({ s16le: pcm });
  const name = `recording-${Date.now()}.wav`;
  if (wav.byteLength > limit) {
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: fileAttachmentTooLargeMessage(mNow(msg("Audio")), limit, mNow),
    });
  }
  const id = randomUUID();
  const path = `composer-attachments/${id}-${name}`;
  await t3Platform().writeCacheFileBytes(path, wav.buffer);
  return {
    id,
    kind: "file",
    path,
    name,
    mimeType: "audio/wav",
    sizeBytes: wav.byteLength,
    width: 0,
    height: 0,
    thumbnailPath: "",
  };
}

const STAGED_PASTED_FILE_NAME = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}-(.+)$/is;

/** The iOS editor stages a pasted document as `<uuid>-<name>` and a pasted image as `pasted-<uuid>.<extension>`. */
function pastedFileName(stagedName: string): string | null {
  return STAGED_PASTED_FILE_NAME.exec(stagedName)?.[1] ?? null;
}

/**
 * apps/mobile's onNativePasteImages: pasted or dropped images join the draft, fitted like picks,
 * and documents pasted from other iOS apps join it as files.
 */
export const addPastedImages = trackImport("paste", importPastedImages);

/** Reserve the draft and attachment order before UIKit waits for the item providers. */
export function beginNativePaste(
  input: Omit<Parameters<typeof addPastedImages>[0], "fileURLs" | "providerFailed">,
) {
  type Result = Pick<Parameters<typeof addPastedImages>[0], "fileURLs" | "providerFailed">;
  let finish!: (result: Result) => void;
  const files = new Promise<Result>((resolve) => {
    finish = resolve;
  });
  const imported = trackImport("paste", async (source: typeof input, readTarget, addition) => {
    const result = await files;
    const target = readTarget();
    if (!target) return;
    await importPastedImages(
      {
        ...source,
        ...result,
        key: target.key,
        environmentId: target.environmentId,
        existingCount: target.moved ? 0 : source.existingCount,
      },
      readTarget,
      addition,
    );
  })(input);
  return (fileURLs: readonly string[], providerFailed: boolean) => {
    finish({ fileURLs, providerFailed });
    return imported;
  };
}

async function importPastedImages(
  input: {
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly existingCount: number;
    readonly fileURLs: ReadonlyArray<string>;
    readonly providerFailed: boolean;
    readonly onFailure: () => void;
  },
  readTarget: () => ImportTarget<{ environmentId: EnvironmentId }> | null,
  addition: AttachmentAddition,
): Promise<void> {
  const pastesFiles = input.fileURLs.some(
    (url) => pastedFileName(url.slice(url.lastIndexOf("/") + 1)) !== null,
  );
  const title = pastesFiles
    ? mNow(msg("Could not attach file"))
    : mNow(msg("Could not paste images"));
  const fail = (message: string) => {
    // Cancel the held send before trackImport releases the draft.
    input.onFailure();
    reportImportProblem(readTarget()?.key ?? input.key, title, message);
  };
  const unreadable = msg("Some images could not be read.");
  if (input.fileURLs.length === 0) return fail(mNow(unreadable));
  const draftLimit = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount;
  const remaining = draftLimit - readDraftAttachments(input.key).length;
  if (remaining <= 0) return fail(mNow(ATTACHMENT_LIMIT_MESSAGE));
  const files = input.fileURLs.slice(0, remaining);
  let result: Awaited<ReturnType<T3UIKit["importAttachmentFiles"]>>;
  try {
    picker ??= new T3UIKit();
    result = await picker.importAttachmentFiles(
      files,
      pickerOptions(remaining, 0, readOriginalImageLimit(input.environmentId)),
    );
  } catch {
    if (readTarget()) fail(mNow(msg("Try again.")));
    return;
  }
  const target = readTarget();
  if (target === null) return discardAttachmentFiles(result.attachments);
  const accepted: DraftAttachment[] = [];
  const rejected: PickedAttachment[] = [];
  const problems: string[] = [];
  if (input.fileURLs.length > remaining) problems.push(mNow(ATTACHMENT_LIMIT_MESSAGE));
  const failedFiles = result.failedNames.flatMap((name) => pastedFileName(name) ?? []);
  if (
    input.providerFailed ||
    result.failedNames.length > failedFiles.length ||
    result.attachments.filter(({ kind }) => kind !== "converted").length + failedFiles.length <
      files.length
  ) {
    problems.push(mNow(unreadable));
  }
  for (const name of failedFiles) problems.push(mNow(msg`Could not read '${{ name }}'.`));
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(target.environmentId));
  const maxUploadBytes = config?.environment.capabilities.fileAttachments?.maxUploadBytes;
  const current = readDraftAttachments(target.key);
  const available = Math.max(
    0,
    (target.moved ? PROVIDER_SEND_TURN_MAX_ATTACHMENTS : draftLimit) - current.length,
  );
  for (const picked of withoutSurplusCopies(result.attachments, available)) {
    const kind = draftKind(picked) === "image" ? "image" : "file";
    const name = pastedFileName(picked.name) ?? picked.name;
    const limit =
      kind === "image" ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : fileUploadLimit(maxUploadBytes ?? 0);
    const problem =
      kind === "file" && maxUploadBytes === undefined
        ? mNow(msg("This server does not support file attachments."))
        : picked.sizeBytes > limit
          ? fileAttachmentTooLargeMessage(name, limit, mNow)
          : null;
    if (problem !== null) {
      rejected.push(picked);
      if (!problems.includes(problem)) problems.push(problem);
      continue;
    }
    accepted.push({ ...picked, name, kind, id: randomUUID() });
  }
  const kept = accepted.slice(0, available);
  if (accepted.length > available) {
    rejected.push(...accepted.slice(available));
    const limitProblem = mNow(ATTACHMENT_LIMIT_MESSAGE);
    if (!problems.includes(limitProblem)) problems.push(limitProblem);
  }
  discardAttachmentFiles(rejected);
  if (kept.length > 0) {
    setDraft(target.key, target.environmentId, insertInAddedOrder(current, kept, addition));
  }
  if (problems.length > 0) fail(problems.join("\n\n"));
}

/**
 * apps/mobile's onNativePasteText: a paste too long for the draft becomes a `pasted-text.txt`
 * attachment. Resolves false when the server cannot take it as a file, so the caller can insert it.
 */
export const addPastedTextAttachment = trackImport("paste", importPastedText);

async function importPastedText(
  input: {
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly text: string;
    /** A queued message being edited keeps its attachments outside the draft. */
    readonly existingAttachmentNames?: ReadonlyArray<string>;
  },
  readTarget: () => ImportTarget<typeof input> | null,
  addition: AttachmentAddition,
): Promise<boolean> {
  const title = mNow(msg("Could not attach pasted text"));
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(input.environmentId));
  const maxUploadBytes = config?.environment.capabilities.fileAttachments?.maxUploadBytes;
  if (maxUploadBytes === undefined) return false;
  const existing = readDraftAttachments(input.key);
  const draftLimit =
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS - (input.existingAttachmentNames?.length ?? 0);
  if (existing.length >= draftLimit) {
    reportImportProblem(input.key, title, mNow(ATTACHMENT_LIMIT_MESSAGE));
    return true;
  }
  const name = nextPastedTextFileName([
    ...(input.existingAttachmentNames ?? []),
    ...existing.map((attachment) => attachment.name),
  ]);
  const sizeBytes = new TextEncoder().encode(input.text).byteLength;
  const limit = fileUploadLimit(maxUploadBytes);
  if (sizeBytes > limit) {
    reportImportProblem(input.key, title, fileAttachmentTooLargeMessage(name, limit, mNow));
    return true;
  }
  const id = randomUUID();
  const path = `composer-attachments/${id}-${name}`;
  try {
    await t3Platform().writeCacheFile(path, input.text);
  } catch {
    const failed = readTarget();
    if (failed) reportImportProblem(failed.key, title, mNow(msg("Try again.")));
    return true;
  }
  const target = readTarget();
  const current = target === null ? EMPTY : readDraftAttachments(target.key);
  if (
    target === null ||
    current.length >= (target.moved ? PROVIDER_SEND_TURN_MAX_ATTACHMENTS : draftLimit)
  ) {
    void t3Platform()
      .removeCacheFiles(path)
      .catch(() => undefined);
    if (target) reportImportProblem(target.key, title, mNow(ATTACHMENT_LIMIT_MESSAGE));
    return true;
  }
  const targetLimit = readFileLimit(target.environmentId);
  if (targetLimit === null || sizeBytes > targetLimit) {
    void t3Platform()
      .removeCacheFiles(path)
      .catch(() => undefined);
    reportImportProblem(
      target.key,
      title,
      targetLimit === null
        ? mNow(msg("This server does not support file attachments."))
        : fileAttachmentTooLargeMessage(name, targetLimit, mNow),
    );
    return true;
  }
  const pasted: DraftAttachment = {
    id,
    kind: "file",
    path,
    name,
    mimeType: "text/plain;charset=utf-8",
    sizeBytes,
    width: 0,
    height: 0,
    thumbnailPath: "",
    source: { _tag: "pasted-text" },
  };
  setDraft(target.key, target.environmentId, insertInAddedOrder(current, [pasted], addition));
  return true;
}

const HTML_PREVIEW_COPIES = "attachment-previews/draft-html";

/** Quick Look reads undeclared UTF-8 HTML as Windows-1252 unless it starts with a byte order mark. */
async function draftPreviewPaths(
  attachments: ReadonlyArray<DraftAttachment>,
): Promise<Array<string>> {
  const isHtml = (attachment: DraftAttachment) => filePreviewKind(attachment) === "html";
  if (Platform.OS !== "ios" || !attachments.some(isHtml)) {
    return attachments.map((attachment) => attachment.path);
  }
  // Quick Look reports no dismissal, so the copies stay until the next HTML preview.
  await t3Platform()
    .removeCacheFiles(HTML_PREVIEW_COPIES)
    .catch(() => undefined);
  return Promise.all(
    attachments.map(async (attachment) => {
      if (!isHtml(attachment)) return attachment.path;
      try {
        const bytes = await t3Platform().readCacheFileBytes(attachment.path);
        const html = decodeUndeclaredUtf8Html(bytes);
        if (html === null) return attachment.path;
        const copy = `${HTML_PREVIEW_COPIES}/${attachment.id}.html`;
        await t3Platform().writeCacheFile(copy, `\uFEFF${html}`);
        return copy;
      } catch {
        return attachment.path;
      }
    }),
  );
}

/** apps/mobile's draft attachment preview: Quick Look over the draft's files, from `id`. */
export async function previewDraftAttachments(
  attachments: ReadonlyArray<DraftAttachment>,
  id: string,
): Promise<void> {
  const paths = await draftPreviewPaths(attachments);
  picker ??= new T3UIKit();
  picker.previewCacheFiles(
    paths,
    attachments.map((attachment) =>
      voiceMessageDuration(attachment) === null ? attachment.name : mNow(msg("Audio")),
    ),
    Math.max(
      0,
      attachments.findIndex((attachment) => attachment.id === id),
    ),
  );
}

/**
 * apps/mobile's Photo Library and Choose Files: picks into the draft up to the per-message cap,
 * alerting what could not be attached.
 */
export const pickDraftAttachments = trackImport("pick", importPickedAttachments);

async function importPickedAttachments(
  input: {
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly source: "media" | "camera" | "files";
    readonly readExistingCount: () => number;
  },
  readTarget: () => ImportTarget<typeof input> | null,
  addition: AttachmentAddition,
): Promise<void> {
  const { key, environmentId, source } = input;
  const title =
    source === "files"
      ? mNow(msg("Could not attach file"))
      : mNow(msg("Could not attach photo or video"));
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  const maxUploadBytes = config?.environment.capabilities.fileAttachments?.maxUploadBytes;
  if (source === "files" && maxUploadBytes === undefined) {
    void showAlert(title, mNow(msg("This server does not support file attachments.")));
    return;
  }
  const draftSlots = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - readDraftAttachments(key).length;
  const remaining = draftSlots - input.readExistingCount();
  if (remaining <= 0) {
    void showAlert(title, mNow(ATTACHMENT_LIMIT_MESSAGE));
    return;
  }
  picker ??= new T3UIKit();
  // Android truncates document URIs at this size, and the draft may move to a server that takes
  // more, so only a camera recording stops at this server's limit. Keep the draft's import limit
  // so an oversized file doesn't hide a later valid pick.
  const options = pickerOptions(
    source === "files" ? draftSlots : remaining,
    maxUploadBytes === undefined
      ? 0
      : source === "camera"
        ? fileUploadLimit(maxUploadBytes)
        : MAX_IMPORT_BYTES,
    readOriginalImageLimit(environmentId),
  );
  let result: Awaited<ReturnType<T3UIKit["pickMedia"]>>;
  try {
    result =
      source === "media"
        ? await picker.pickMedia(options)
        : source === "camera"
          ? await picker.takePhoto(options)
          : await picker.pickDocuments(options);
  } catch (error) {
    if (!readTarget()) return;
    if (source === "camera") return showCameraError(title, error);
    void showAlert(
      title,
      source === "media"
        ? mNow(msg("Could not open the photo library."))
        : mNow(msg("Could not open the file picker.")),
    );
    return;
  }
  const target = readTarget();
  if (target === null) return discardAttachmentFiles(result.attachments);
  const current = readDraftAttachments(target.key);
  const available =
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS -
    current.length -
    (target.moved ? 0 : input.readExistingCount());
  const fileLimit = readFileLimit(target.environmentId);
  const problems = result.failedNames.map((name) => mNow(msg`Could not read '${{ name }}'.`));
  const accepted: DraftAttachment[] = [];
  const rejected: PickedAttachment[] = [];
  for (const picked of withoutSurplusCopies(result.attachments, available)) {
    const kind = draftKind(picked);
    const problem =
      accepted.length >= available
        ? mNow(ATTACHMENT_LIMIT_MESSAGE)
        : kind === "video" && (!options.includeVideos || fileLimit === null)
          ? mNow(msg("Video attachments are unavailable here."))
          : kind === "image"
            ? picked.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
              ? fileAttachmentTooLargeMessage(picked.name, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, mNow)
              : null
            : fileLimit === null
              ? mNow(msg("This server does not support file attachments."))
              : picked.sizeBytes > fileLimit
                ? fileAttachmentTooLargeMessage(picked.name, fileLimit, mNow)
                : null;
    if (problem === null) {
      accepted.push({ ...picked, kind, id: randomUUID() });
    } else {
      rejected.push(picked);
      if (!problems.includes(problem)) problems.push(problem);
    }
  }
  discardAttachmentFiles(rejected);
  if (accepted.length > 0) {
    setDraft(target.key, target.environmentId, insertInAddedOrder(current, accepted, addition));
  }
  if (problems.length > 0) reportImportProblem(target.key, title, problems.join("\n\n"));
}

/**
 * Imports files shared from another app (iOS Share Extension or Android Share Intent) into a
 * composer draft, enforcing per-message count and server file-size caps.
 */
export const addSharedAttachmentFiles = trackImport("paste", importSharedAttachments);

/** Brings along the files that pasted context names, from the environment it was copied from. */
export const addPastedContextFiles = trackImport(
  "paste",
  async (
    input: {
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly source: EnvironmentId;
      readonly files: ReadonlyArray<{
        readonly attachmentId: string;
        readonly name: string;
        readonly mimeType: string;
      }>;
    },
    readTarget,
    addition,
  ): Promise<void> => {
    const title = mNow(msg("Could not paste context"));
    const downloads = await Promise.all(
      input.files.map(async ({ attachmentId, name, mimeType }) => {
        const url = await refreshAssetUrl(input.source, {
          _tag: "attachment",
          attachmentId,
          fileName: name,
        });
        return url === null
          ? null
          : await downloadToFile(url, { name, mimeType }).catch(() => null);
      }),
    );
    const found = downloads.filter((download) => download !== null);
    const target = readTarget();
    if (target !== null) {
      const { warnings } = await importSharedAttachments(
        {
          key: target.key,
          environmentId: target.environmentId,
          fileURLs: found.map(({ fileUrl }) => fileUrl),
        },
        readTarget,
        addition,
      );
      const problems =
        found.length === input.files.length
          ? warnings
          : [
              mNow(
                msg(
                  "Some attachments could not be copied. Reconnect to the source environment and copy them again.",
                ),
              ),
              ...warnings,
            ];
      if (problems.length > 0) reportImportProblem(target.key, title, problems.join("\n"));
    }
    found.forEach(discardDownload);
  },
);

async function importSharedAttachments(
  input: {
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly fileURLs: ReadonlyArray<string>;
    /** The names to show, by the files' own; the share extension stages them under others. */
    readonly originalNames?: ReadonlyMap<string, string>;
  },
  readTarget: () => ImportTarget<{ environmentId: EnvironmentId }> | null,
  addition: AttachmentAddition,
): Promise<{ readonly addedCount: number; readonly warnings: ReadonlyArray<string> }> {
  if (input.fileURLs.length === 0) return { addedCount: 0, warnings: [] };
  const remaining = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - readDraftAttachments(input.key).length;
  if (remaining <= 0) {
    return { addedCount: 0, warnings: [mNow(ATTACHMENT_LIMIT_MESSAGE)] };
  }
  const warnings: string[] = [];
  if (input.fileURLs.length > remaining) {
    warnings.push(mNow(ATTACHMENT_LIMIT_MESSAGE));
  }
  picker ??= new T3UIKit();
  let result: Awaited<ReturnType<T3UIKit["importAttachmentFiles"]>>;
  try {
    // The draft may move to a server that takes more, so its limit applies after the copy.
    result = await picker.importAttachmentFiles(
      input.fileURLs.slice(0, remaining),
      pickerOptions(remaining, MAX_IMPORT_BYTES, readOriginalImageLimit(input.environmentId)),
    );
  } catch {
    if (!readTarget()) return { addedCount: 0, warnings: [] };
    return {
      addedCount: 0,
      warnings: [...warnings, mNow(msg("Could not import shared content."))],
    };
  }
  const target = readTarget();
  if (target === null) {
    discardAttachmentFiles(result.attachments);
    return { addedCount: 0, warnings: [] };
  }
  const current = readDraftAttachments(target.key);
  const available = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - current.length;
  const fileLimit = readFileLimit(target.environmentId);
  const stem = (name: string) => name.replace(/\.[^.]+$/, "");
  const originalName = (staged: string) => {
    const name = input.originalNames?.get(staged);
    if (name !== undefined) return name;
    // A converted picture has the name of its original, with another extension.
    const original = [...(input.originalNames ?? [])].find(([file]) => stem(file) === stem(staged));
    return original === undefined ? staged : `${stem(original[1])}.jpg`;
  };
  for (const failed of result.failedNames) {
    warnings.push(mNow(msg`Could not read '${{ name: originalName(failed) }}'.`));
  }
  const accepted: DraftAttachment[] = [];
  const rejected: PickedAttachment[] = [];
  for (const staged of withoutSurplusCopies(result.attachments, available)) {
    const picked = { ...staged, name: originalName(staged.name) };
    const kind = draftKind(picked);
    const problem =
      accepted.length >= available
        ? mNow(ATTACHMENT_LIMIT_MESSAGE)
        : picked.sizeBytes <= 0
          ? mNow(msg`'${{ name: picked.name }}' is empty or could not be read.`)
          : kind === "image"
            ? picked.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
              ? fileAttachmentTooLargeMessage(picked.name, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, mNow)
              : null
            : fileLimit === null
              ? mNow(
                  msg`'${{ name: picked.name }}' was skipped because this server does not support files.`,
                )
              : picked.sizeBytes > fileLimit
                ? fileAttachmentTooLargeMessage(picked.name, fileLimit, mNow)
                : null;
    if (problem === null) {
      accepted.push({ ...picked, kind, id: randomUUID() });
    } else {
      rejected.push(picked);
      if (!warnings.includes(problem)) warnings.push(problem);
    }
  }
  discardAttachmentFiles(rejected);
  if (accepted.length > 0) {
    setDraft(target.key, target.environmentId, insertInAddedOrder(current, accepted, addition));
  }
  return { addedCount: accepted.length, warnings };
}
