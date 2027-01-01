import {
  applyTransfer,
  putAhead,
  putBehind,
  recoverSavedDraft,
} from "@t3tools/client-runtime/state/waiting-messages";
import { queuedEditDraftKey } from "@t3tools/client-runtime/state/queued-edit-draft-key";

import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { useAtomValue } from "@effect/atom-react";
import {
  ForwardCompatibleArray,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  OrchestrationMessageContext,
  type ComposerContextRecord,
} from "@t3tools/contracts/composerContext";
import { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  createDraftSaveReporter,
  mergeSavedDraftAttachments,
  readSavedDrafts,
  UnreadableSavedDraft,
} from "@t3tools/client-runtime/state/saved-drafts";
import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { isUnwrittenReply, replyingToOne } from "@t3tools/client-runtime/state/reply-text";
import { isReplyDraftKey } from "@t3tools/client-runtime/state/reply-draft-key";
import {
  readDraftSelection,
  saveDraftSelection,
} from "@t3tools/client-runtime/composer-editor/selection";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { readDocumentFileMovedFromCache } from "../platform/documentFile.ts";
import { randomUUID, t3Platform } from "../platform/native.ts";
import { whenLaunchSettled } from "../platform/startupTrace.ts";
import { showAlert } from "../ui/uikit.ts";
import {
  discardAttachmentFiles,
  keepAttachmentFiles,
  SavedDraftAttachment,
} from "./attachmentCache.ts";
import { appAtomRegistry } from "./registry.ts";
import { clearWhenEnvironmentRemoved } from "../connection/environmentOwnedData.ts";

/**
 * apps/mobile's composer drafts: each composer's unsent text and the context records its mention
 * chips name, kept as a documents file so a draft survives leaving the thread, relaunching and the
 * OS purging the cache. The same atomic file saves the waiting messages that now own sent drafts.
 */
const DRAFTS_FILE = "composer-drafts.json";
const SAVE_DELAY_MS = 300;

const NewChat = Schema.Struct({
  threadId: ThreadId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  workspaceMode: Schema.NullOr(Schema.Literals(["local", "worktree"])),
  baseBranch: Schema.NullOr(Schema.String),
  startFromOrigin: Schema.NullOr(Schema.Boolean),
  repositories: Schema.NullOr(Schema.Array(Schema.String)),
  pullRequestReference: Schema.optionalKey(Schema.String),
  captain: Schema.optionalKey(Schema.Boolean),
  environmentPicked: Schema.optionalKey(Schema.Boolean),
  group: Schema.optionalKey(ThreadGroup),
});

// What a new chat's composer holds only in memory: its model and permission picks and its files,
// whose copies leave the cache directory once the draft is saved.
const NewChatPicks = Schema.Struct({
  modelSelection: Schema.optionalKey(ModelSelection),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  attachments: Schema.Array(SavedDraftAttachment),
});

export interface ComposerDraft {
  readonly newChat?: typeof NewChat.Type;
  readonly newChatFromCache?: true;
  readonly newChatPicks?: typeof NewChatPicks.Type;
  readonly text: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
}

const EMPTY_DRAFT: ComposerDraft = { text: "", records: [] };

const QUEUED_EDIT_MARKER = "~queued-edit~";
const REVIEW_COMMENT_MARKER = "~review-comment~";

/** The files of a review comment while it is written. They end with its sheet, so none are saved. */
export function reviewCommentDraftKey(ref: ScopedThreadRef): string {
  return `${scopedThreadKey(ref)}${REVIEW_COMMENT_MARKER}`;
}

export { queuedEditDraftKey };

/** Records only back mention chips inside `text`, so whitespace-only text has no live draft. */
export function isEmptyComposerDraft(draft: ComposerDraft | undefined): boolean {
  return draft === undefined || draft.text.trim() === "";
}

export const existingDraftFilesAtom = Atom.make<
  Readonly<
    Record<
      string,
      {
        readonly environmentId: EnvironmentId;
        readonly attachments: ReadonlyArray<typeof SavedDraftAttachment.Type>;
      }
    >
  >
>({}).pipe(Atom.keepAlive);
const PendingSend = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  commandId: CommandId,
  pairingId: Schema.optional(Schema.String),
  createdAt: Schema.String,
  text: Schema.String,
  answers: Schema.optional(MessageId),
  context: Schema.optional(OrchestrationMessageContext),
  attachments: Schema.Array(SavedDraftAttachment),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  dispatchMode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
  freshContext: Schema.optional(Schema.Boolean),
  compactBeforeSend: Schema.optional(Schema.Boolean),
  // Stored before the RPC, so even a relaunch offline knows whether withdrawal is required.
  attempted: Schema.optional(Schema.Boolean),
  uploaded: Schema.optional(Schema.Array(ChatAttachment)),
});
export type PendingSend = typeof PendingSend.Type;
const decodePending = Schema.decodeUnknownOption(PendingSend);
let unreadableSends: readonly unknown[] = [];
let pending: readonly PendingSend[] = [];
const handledAlerts = new Map<MessageId, EnvironmentId>();
export async function loadPendingSends() {
  await load(true);
  return pending;
}
export function handledAlert(id: MessageId) {
  return handledAlerts.has(id);
}

const SavedDraft = Schema.Struct({
  // The machine of `attachments`.
  environmentId: Schema.optionalKey(EnvironmentId),
  attachments: Schema.optionalKey(Schema.Array(SavedDraftAttachment)),
  selection: Schema.optionalKey(Schema.Struct({ start: Schema.Number, end: Schema.Number })),
  text: Schema.String,
  context: Schema.optional(OrchestrationMessageContext),
  newChat: Schema.optionalKey(NewChat),
  newChatPicks: Schema.optionalKey(NewChatPicks),
});
const draftsDocument = <Draft extends Schema.Top>(draft: Draft) =>
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      drafts: Schema.Record(Schema.String, draft),
      pending: Schema.optionalKey(Schema.Array(Schema.Unknown)),
      handledAlerts: Schema.optionalKey(Schema.Array(Schema.Tuple([MessageId, EnvironmentId]))),
      unreadableDrafts: Schema.optionalKey(Schema.Array(UnreadableSavedDraft)),
    }),
  );
const decodeDocument = Schema.decodeUnknownOption(draftsDocument(Schema.Unknown));
const decodeDraft = Schema.decodeUnknownOption(SavedDraft);
const encodeDocument = Schema.encodeUnknownSync(draftsDocument(SavedDraft));
const decodeUnreadableFiles = Schema.decodeUnknownOption(
  Schema.Struct({
    newChatPicks: Schema.Struct({ attachments: ForwardCompatibleArray(SavedDraftAttachment) }),
  }),
);

const state = Atom.make<{
  readonly drafts: Readonly<Record<string, ComposerDraft>>;
  readonly ready: boolean;
}>({ drafts: {}, ready: false }).pipe(Atom.keepAlive, Atom.withLabel("nitro:composer-drafts"));

export const composerDraftsAtom = Atom.map(state, (value) => value.drafts);
export const composerDraftsReadyAtom = Atom.map(state, (value) => value.ready);

/** Messages that have not left yet. The file keeps them ahead of what was typed since. */
const unsentMessages = new Set<{
  readonly key: string;
  readonly text: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
}>();

// Drafts no composer can show. They are written back as they were read.
let unreadableDrafts: ReadonlyArray<UnreadableSavedDraft> = [];
let loading: Promise<void> | undefined;
let writes: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let retryNeeded = false;
const reportDraftSave = createDraftSaveReporter(() => {
  void showAlert(
    m(msg("Draft not saved")),
    m(msg("Storage may be full. Copy your text before you close T3 Code.")),
  );
});

function mergeNewChatPicks(
  existing: ComposerDraft["newChatPicks"],
  recovered: ComposerDraft["newChatPicks"],
): ComposerDraft["newChatPicks"] {
  if (!existing || !recovered) return existing ?? recovered;
  return {
    ...recovered,
    ...existing,
    attachments: mergeSavedDraftAttachments(existing.attachments, recovered.attachments),
  };
}

function keepDraftFiles(drafts: ReadonlyArray<Pick<ComposerDraft, "newChatPicks">>) {
  void keepAttachmentFiles(drafts.flatMap((draft) => draft.newChatPicks?.attachments ?? []));
}

function unreadableFiles(draft: UnreadableSavedDraft["draft"]) {
  const files = decodeUnreadableFiles(draft);
  return Option.isSome(files) ? files.value.newChatPicks.attachments : [];
}

async function readDraftDocument() {
  const raw = await readDocumentFileMovedFromCache(t3Platform(), DRAFTS_FILE);
  if (raw === undefined) return undefined;
  const document = decodeDocument(raw);
  if (Option.isSome(document)) return document;
  // Keep the exact bytes before any draft or outbox write can replace the damaged document.
  await t3Platform().writeDocumentFile(`composer-drafts-unreadable-${randomUUID()}.json`, raw);
  void whenLaunchSettled().then(() =>
    showAlert(
      m(msg("Your drafts could not be read")),
      m(
        msg(
          "Your drafts and the messages waiting to be sent are missing, because their file is damaged. A copy of it was kept.",
        ),
      ),
    ),
  );
  return undefined;
}

function load(required = false) {
  loading ??= readDraftDocument()
    .then((document) => {
      const saved: Record<string, ComposerDraft> = {};
      const restoredFiles: Record<
        string,
        {
          environmentId: EnvironmentId;
          attachments: ReadonlyArray<typeof SavedDraftAttachment.Type>;
        }
      > = {};
      if (document?._tag === "Some") {
        const sends: PendingSend[] = [];
        const unrecognized: unknown[] = [];
        for (const item of document.value.pending ?? []) {
          const send = decodePending(item);
          if (Option.isSome(send)) sends.push(send.value);
          else unrecognized.push(item);
        }
        pending = sends;
        unreadableSends = unrecognized;
        for (const [id, environment] of document.value.handledAlerts ?? [])
          handledAlerts.set(id, environment);
        void keepAttachmentFiles(pending.flatMap((send) => send.attachments));
        const read = readSavedDrafts(document.value, decodeDraft);
        // Earlier builds saved no machine with the files, and its id can contain the separator.
        const known = [
          ...handledAlerts.values(),
          ...pending.map((send) => send.environmentId),
          ...read.drafts.flatMap(([, draft]) => [
            ...(draft.environmentId ? [draft.environmentId] : []),
            ...(draft.newChat ? [draft.newChat.environmentId] : []),
          ]),
        ].sort((a, b) => b.length - a.length);
        const environmentOf = (key: string) =>
          known.find((id) => key.startsWith(`${id}:`)) ?? parseScopedThreadKey(key)?.environmentId;
        unreadableDrafts = read.unreadableDrafts;
        for (const [key, draft] of read.drafts) {
          if (draft.selection) saveDraftSelection(key, draft.text, draft.selection);
          const environmentId = draft.environmentId ?? environmentOf(key);
          if (environmentId && draft.attachments?.length) {
            restoredFiles[key] = {
              environmentId,
              attachments: mergeSavedDraftAttachments(
                restoredFiles[key]?.attachments ?? [],
                draft.attachments,
              ),
            };
          }
          const records = draft.context?.records ?? [];
          const existing = saved[key];
          const newChat = existing?.newChat ?? draft.newChat;
          const newChatPicks = mergeNewChatPicks(existing?.newChatPicks, draft.newChatPicks);
          const merged = existing
            ? putAhead(existing, draft.text, records)
            : { text: draft.text, records };
          saved[key] = {
            ...merged,
            text: replyingToOne(merged.text),
            ...(newChat ? { newChat, newChatFromCache: true } : {}),
            ...(newChatPicks ? { newChatPicks } : {}),
          };
        }
      }
      const before = appAtomRegistry.get(state);
      const current = before.drafts;
      const drafts = { ...saved, ...current };
      // On a retry the editor may already contain words typed while storage was unavailable.
      if (before.ready) {
        for (const [key, prior] of Object.entries(saved)) {
          const typed = current[key];
          if (typed) drafts[key] = recoverSavedDraft(prior, typed);
        }
      }
      // An edit of a queued message ends with the app, so the draft it left goes back to its
      // thread's composer when that is empty and is dropped otherwise.
      for (const [key, draft] of Object.entries(saved)) {
        const marker = key.indexOf(QUEUED_EDIT_MARKER);
        if (marker === -1 || key in current) continue;
        delete drafts[key];
        const threadKey = key.slice(0, marker);
        // Attachment chips with no record are the queued message's own, which stay with it.
        const recordIds = new Set(draft.records.map((record) => record.contextId));
        const text = replaceComposerContextReferences(draft.text, (reference) =>
          (reference.kind === "file" || reference.kind === "image") &&
          !recordIds.has(reference.contextId)
            ? ""
            : reference.source,
        );
        if (isEmptyComposerDraft(drafts[threadKey])) drafts[threadKey] = { ...draft, text };
        const held = restoredFiles[key];
        if (held) {
          restoredFiles[threadKey] = {
            ...held,
            attachments: mergeSavedDraftAttachments(
              held.attachments,
              restoredFiles[threadKey]?.attachments ?? [],
            ),
          };
          delete restoredFiles[key];
        }
      }
      for (const [key, files] of Object.entries(appAtomRegistry.get(existingDraftFilesAtom))) {
        restoredFiles[key] = {
          ...files,
          attachments: mergeSavedDraftAttachments(
            files.attachments,
            restoredFiles[key]?.attachments ?? [],
          ),
        };
      }
      appAtomRegistry.set(existingDraftFilesAtom, restoredFiles);
      void keepAttachmentFiles(
        Object.values(restoredFiles).flatMap(({ attachments }) => attachments),
      );
      appAtomRegistry.set(state, { drafts, ready: true });
      // Earlier builds left these files in the cache.
      keepDraftFiles(Object.values(drafts));
      void keepAttachmentFiles(unreadableDrafts.flatMap(({ draft }) => unreadableFiles(draft)));
    })
    .catch((error: unknown) => {
      loading = undefined;
      appAtomRegistry.update(state, (current) =>
        current.ready ? current : { ...current, ready: true },
      );
      throw error;
    });
  // In-memory edits can continue, but a write must first retry the failed read.
  return required ? loading : loading.catch(() => undefined);
}

function savedSelection(key: string, text: string) {
  const range = readDraftSelection(key, text);
  return range ? { selection: { start: range.start, end: range.end } } : {};
}

type Change = {
  kind: "write" | "remove" | "recover";
  entry: PendingSend;
  consume?: Parameters<typeof applyTransfer>[0]["consume"];
};
// A single documents-file replacement hands ownership between draft and queue.
// No restart can observe the text missing from both or ready to send from both.
export function savePendingSend(change: Change) {
  return save(change);
}
/** Every composer's text and records, and the files beside them, which one document holds. */
export interface SavedDraftState {
  readonly drafts: Readonly<Record<string, ComposerDraft>>;
  readonly files: Atom.Type<typeof existingDraftFilesAtom>;
}

export function readSavedDraftState(): SavedDraftState {
  return {
    drafts: appAtomRegistry.get(state).drafts,
    files: appAtomRegistry.get(existingDraftFilesAtom),
  };
}

export function commitSavedDrafts({ drafts, files }: SavedDraftState): void {
  Atom.batch(() => {
    appAtomRegistry.set(existingDraftFilesAtom, files);
    appAtomRegistry.update(state, (current) => ({ ...current, drafts }));
  });
}

/** Runs `task` after the read, so a write never drops drafts the file holds, and beside no other. */
export function runDraftWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writes.then(() => load(true)).then(task);
  writes = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function save(change?: Change) {
  return runDraftWrite(async () => {
    const current = { ...appAtomRegistry.get(state).drafts };
    const files = { ...appAtomRegistry.get(existingDraftFilesAtom) };
    let messages = pending;
    const alerts = new Map(handledAlerts);
    if (change) {
      const { entry } = change;
      const others = pending.filter((send) => send.messageId !== entry.messageId);
      messages =
        change.kind !== "write"
          ? others
          : others.length === pending.length
            ? [...pending, entry]
            : pending.map((send) => (send.messageId === entry.messageId ? entry : send));
      if (entry.messageId.startsWith("push-reply:") && change.kind !== "remove")
        alerts.set(entry.messageId, entry.environmentId);
      applyTransfer(change, current, files);
    }
    await writeSavedDrafts({ drafts: current, files }, messages, alerts);
    if (!change) return;
    pending = messages;
    if (change.entry.messageId.startsWith("push-reply:") && change.kind !== "remove")
      handledAlerts.set(change.entry.messageId, change.entry.environmentId);
    if (!change.consume && change.kind !== "recover") return;
    const latest = appAtomRegistry.get(state);
    const live = { ...latest.drafts };
    const latestFiles = { ...appAtomRegistry.get(existingDraftFilesAtom) };
    applyTransfer(change, live, latestFiles);
    Atom.batch(() => {
      appAtomRegistry.set(state, { ...latest, drafts: live });
      appAtomRegistry.set(existingDraftFilesAtom, latestFiles);
    });
  });
}

/** Writes `saved`, which need not be what is in memory. Only for a task of `runDraftWrite`. */
export async function writeSavedDrafts(
  { drafts: saved, files: held }: SavedDraftState,
  messages: ReadonlyArray<PendingSend> = pending,
  alerts: ReadonlyMap<string, EnvironmentId> = handledAlerts,
): Promise<void> {
  const files = Object.fromEntries(
    Object.entries(held).filter(([key]) => !key.endsWith(REVIEW_COMMENT_MARKER)),
  );
  const current = { ...saved };
  // Newest first, because each goes on top of the one before.
  for (const { key, text, records } of [...unsentMessages].reverse()) {
    current[key] = putAhead(current[key] ?? EMPTY_DRAFT, text, records);
  }
  for (const key of Object.keys(files)) current[key] ??= EMPTY_DRAFT;
  const drafts = Object.fromEntries(
    Object.entries(current).flatMap(([key, draft]) =>
      (isEmptyComposerDraft(draft) ||
        (isReplyDraftKey(key) && isUnwrittenReply({ text: draft.text, attachments: [] }))) &&
      !draft.newChatPicks?.attachments.length &&
      !files[key]?.attachments.length
        ? []
        : [
            [
              key,
              {
                text: draft.text,
                ...(!draft.newChat && files[key]?.attachments.length
                  ? {
                      environmentId: files[key].environmentId,
                      attachments: files[key].attachments,
                    }
                  : {}),
                ...savedSelection(key, draft.text),
                ...(draft.newChat ? { newChat: draft.newChat } : {}),
                ...(draft.newChatPicks ? { newChatPicks: draft.newChatPicks } : {}),
                // One draft over the limit would stop the save of all of them.
                ...(draft.records.length > 0
                  ? {
                      context: {
                        version: 1 as const,
                        records: draft.records.slice(0, COMPOSER_CONTEXT_MAX_RECORDS),
                      },
                    }
                  : {}),
              },
            ] as const,
          ],
    ),
  );
  void keepAttachmentFiles(Object.values(files).flatMap(({ attachments }) => attachments));
  await t3Platform().writeDocumentFile(
    DRAFTS_FILE,
    encodeDocument({
      version: 1,
      drafts,
      ...(messages.length || unreadableSends.length
        ? { pending: [...messages, ...unreadableSends] }
        : {}),
      ...(alerts.size ? { handledAlerts: [...alerts] } : {}),
      ...(unreadableDrafts.length > 0 ? { unreadableDrafts } : {}),
    }),
  );
  retryNeeded = false;
  reportDraftSave(true);
  keepDraftFiles(Object.values(drafts));
}

/** A failed write leaves the draft in memory; the next edit or flush writes again. */
function saveQuietly() {
  void save().catch(() => {
    retryNeeded = true;
    reportDraftSave(false);
  });
}

export function scheduleSave() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    saveQuietly();
  }, SAVE_DELAY_MS);
}

/** Writes a pending save now, before the OS can suspend the app ahead of its timer. */
export function flushComposerDrafts(): Promise<void> {
  if (timer !== undefined || retryNeeded) {
    clearTimeout(timer);
    timer = undefined;
    saveQuietly();
  }
  return writes;
}

/** Whether the file holds every draft, once `flushComposerDrafts` is done. */
export function areComposerDraftsSaved(): boolean {
  return timer === undefined && !retryNeeded;
}

function update(key: string, transform: (draft: ComposerDraft) => ComposerDraft) {
  void load();
  const current = appAtomRegistry.get(state);
  appAtomRegistry.set(state, {
    ...current,
    drafts: { ...current.drafts, [key]: transform(current.drafts[key] ?? EMPTY_DRAFT) },
  });
  scheduleSave();
}

export function readComposerDraft(key: string): ComposerDraft {
  return appAtomRegistry.get(state).drafts[key] ?? EMPTY_DRAFT;
}

/** Resolves once the saved drafts file has been read into memory. */
export function waitForComposerDraftsLoaded(): Promise<void> {
  return load();
}

/** Whether the saved drafts have been read, so a composer that mounted earlier can take its own. */
export function useComposerDraftsReady(): boolean {
  void load();
  return useAtomValue(state, (value) => value.ready);
}

export function setNewChatTarget(
  target: typeof NewChat.Type,
  picks: typeof NewChatPicks.Type,
): void {
  const key = `${target.environmentId}:${target.threadId}`;
  update(key, (draft) => ({ ...draft, newChat: target, newChatPicks: picks }));
}

export function forgetNewChatTarget(key: string): void {
  const { newChat, newChatPicks } = readComposerDraft(key);
  if (newChat === undefined && newChatPicks === undefined) return;
  update(key, ({ text, records }) => ({ text, records }));
}

export function setComposerDraftText(key: string, text: string): void {
  const previous = readComposerDraft(key).text;
  if (previous === text) return;
  update(key, (draft) => ({ ...draft, text: replyingToOne(text, previous) }));
}

/**
 * Adds the record a mention chip names; false when the draft already holds as many records as a
 * message can carry. A record already attached is replaced, so a renamed thread sends its new title.
 */
export function addComposerDraftRecord(key: string, record: ComposerContextRecord): boolean {
  const { records } = readComposerDraft(key);
  const attached = records.some((existing) => existing.contextId === record.contextId);
  if (!attached && records.length >= COMPOSER_CONTEXT_MAX_RECORDS) return false;
  update(key, (draft) => ({
    ...draft,
    records: attached
      ? draft.records.map((existing) =>
          existing.contextId === record.contextId ? record : existing,
        )
      : [...draft.records, record],
  }));
  return true;
}

/** The records whose chips `text` still names, as the context its send carries. */
export function composerDraftContext(
  key: string,
  text: string,
): ReadonlyArray<ComposerContextRecord> {
  const named = new Set(collectComposerContextReferences(text).map((ref) => ref.contextId));
  return readComposerDraft(key).records.filter((record) => named.has(record.contextId));
}

export function clearComposerDraft(key: string): void {
  const draft = readComposerDraft(key);
  if (isReplyDraftKey(key)) {
    const current = appAtomRegistry.get(state);
    const { [key]: _removed, ...drafts } = current.drafts;
    appAtomRegistry.set(state, { ...current, drafts });
    scheduleSave();
    return;
  }
  if (draft.text === "" && draft.records.length === 0) return;
  update(key, ({ text: _text, records: _records, ...newChat }) => ({ ...EMPTY_DRAFT, ...newChat }));
}

/** Keeps a sent message in the file, though its composer is clear, until the returned call. */
export function keepUnsentMessage(
  key: string,
  text: string,
  records: ReadonlyArray<ComposerContextRecord>,
): () => void {
  const message = { key, text, records };
  unsentMessages.add(message);
  scheduleSave();
  return () => {
    if (unsentMessages.delete(message)) scheduleSave();
  };
}

/** Moves `from`'s text and records over `to`'s, e.g. an edit whose queued message started. */
export function moveComposerDraft(from: string, to: string): void {
  const draft = readComposerDraft(from);
  update(to, () => draft);
  clearComposerDraft(from);
}

// A removed environment's drafts go with it, its threads' and their queued edits'.
clearWhenEnvironmentRemoved(async (environmentId) => {
  await load();
  for (const [id, host] of handledAlerts) if (host === environmentId) handledAlerts.delete(id);
  for (const message of unsentMessages) {
    if (message.key.startsWith(`${environmentId}:`)) unsentMessages.delete(message);
  }
  const current = appAtomRegistry.get(state);
  const drafts = { ...current.drafts };
  const files = { ...appAtomRegistry.get(existingDraftFilesAtom) };
  for (const [key, entry] of Object.entries(files)) {
    if (entry.environmentId !== environmentId) continue;
    discardAttachmentFiles(entry.attachments);
    delete files[key];
  }
  appAtomRegistry.set(existingDraftFilesAtom, files);
  for (const [key, draft] of Object.entries(drafts)) {
    if (!key.startsWith(`${environmentId}:`)) continue;
    // A failed outbox read can leave cached files outside the live attachment map.
    if (draft.newChatPicks) discardAttachmentFiles(draft.newChatPicks.attachments);
    delete drafts[key];
  }
  unreadableDrafts = unreadableDrafts.filter(({ key, draft }) => {
    if (!key.startsWith(`${environmentId}:`)) return true;
    discardAttachmentFiles(unreadableFiles(draft));
    return false;
  });
  appAtomRegistry.set(state, { ...current, drafts });
  scheduleSave();
});

/** Puts a failed send's text and records back ahead of any text and records added since. */
export function restoreComposerDraft(
  key: string,
  text: string,
  records: ReadonlyArray<ComposerContextRecord>,
): void {
  update(key, (draft) => putAhead(draft, text, records));
}

/** Adds words that were typed after Send was pressed behind what the draft holds by now. */
export function appendComposerDraft(
  key: string,
  later: Pick<ComposerDraft, "text" | "records">,
): void {
  update(key, (draft) => putBehind(draft, later));
}

const freshSessionFamily = Atom.family((_key: string) => Atom.make(false).pipe(Atom.keepAlive));

/** Set while `/clear` is armed: the thread's next message starts a fresh provider session. */
export function freshSessionAtom(key: string) {
  return freshSessionFamily(key);
}

export function setFreshSessionPending(key: string, pending: boolean): void {
  appAtomRegistry.set(freshSessionFamily(key), pending);
}

const keepFullHistoryFamily = Atom.family((_key: string) => Atom.make(false).pipe(Atom.keepAlive));

/** apps/mobile's compact-before-send opt-out: the thread's next send keeps its full history. */
export function keepFullHistoryAtom(key: string) {
  return keepFullHistoryFamily(key);
}

export function setKeepFullHistory(key: string, keep: boolean): void {
  appAtomRegistry.set(keepFullHistoryFamily(key), keep);
}

const sentOverSuggestionFamily = Atom.family((_key: string) =>
  Atom.make<RunId | null>(null).pipe(Atom.keepAlive),
);

/**
 * The run whose suggestion showed when the thread's last message went out. The thread looks idle
 * until its new run arrives, so that run's suggestion stays hidden, also in a composer mounted
 * meanwhile.
 */
export function sentOverSuggestionAtom(key: string) {
  return sentOverSuggestionFamily(key);
}

export function setSentOverSuggestion(key: string, runId: RunId | null): void {
  appAtomRegistry.set(sentOverSuggestionFamily(key), runId);
}
