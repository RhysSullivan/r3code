import { revealWaitingEdit } from "@t3tools/client-runtime/state/queued-edit-draft-key";
import type { QueuedRunEdit } from "@t3tools/client-runtime/state/queued-message";
export {
  keptQueuedEditAttachments,
  resolveQueuedEditPayload,
  type QueuedRunEdit,
} from "@t3tools/client-runtime/state/queued-message";
import { withoutVoiceReferences } from "@t3tools/client-runtime/user-message";
import * as Equal from "effect/Equal";
import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-react-native";
import {
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import {
  collectComposerInlineTokens,
  restoreTrailingTokenSpace,
} from "@t3tools/shared/composerInlineTokens";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import { collectComposerModelMentions } from "@t3tools/client-runtime/composer-model-mentions";
import {
  makeQueuedRunEditStore,
  resolveQueuedEditExit,
  type QueuedRunsAtom,
} from "@t3tools/client-runtime/queued-run-edit";

import { referencedComposerContext } from "../lib/composerContext";
import { appAtomRegistry } from "./atom-registry";
import {
  abortComposerDraftOperations,
  hasComposerAttachmentImports,
  moveComposerAttachmentImports,
} from "./composerDraftOperations";
import { closeReply, shownDraftKey, useShownDraftKey } from "./open-reply";
import { queuedEditDraftKey } from "./queued-edit-draft-key";
import { chatDraftKey } from "./reply-draft-key";
import { setThreadComposerError } from "./thread-composer-error";
import {
  clearComposerDraft,
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  removeComposerDraftAttachment,
  setComposerDraftContext,
  setComposerDraftText,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

const queuedRunEdits = makeQueuedRunEditStore<QueuedRunEdit>({
  registry: appAtomRegistry,
  label: "mobile-queued-run-edits",
});

export { queuedEditDraftKey } from "./queued-edit-draft-key";

/** The edit in a chat's composer. While the user answers an opened message there, it waits behind it. */
export const getQueuedRunEdit = (threadKey: string): QueuedRunEdit | null =>
  shownDraftKey(threadKey) === threadKey ? queuedRunEdits.get(threadKey) : null;

/** A paste into an edit reuses these instead of copying them, so a failed copy cannot lose one. */
export function queuedEditAttachmentIds(draftKey: string): ReadonlySet<string> {
  for (const [threadKey, edit] of Object.entries(appAtomRegistry.get(queuedRunEdits.atom))) {
    if (queuedEditDraftKey(threadKey, edit.runId) === draftKey)
      return new Set(edit.existingAttachments.map((attachment) => attachment.id));
  }
  return new Set();
}

export const isQueuedRunEditSaving = (threadKey: string): boolean =>
  appAtomRegistry.get(queuedRunEdits.savingAtom)[threadKey] === true;

/**
 * The draft a sheet opened for `requestedKey` should edit now: a queued edit's
 * draft only while that edit is still open, an answer's own draft, else the thread's.
 */
export function activeComposerDraftKey(
  threadKey: string,
  requestedKey: string,
  edit: QueuedRunEdit | null,
): string {
  if (chatDraftKey(requestedKey) === threadKey) return requestedKey;
  return edit !== null && queuedEditDraftKey(threadKey, edit.runId) === requestedKey
    ? requestedKey
    : threadKey;
}

export function useQueuedRunEdit(threadKey: string | null): QueuedRunEdit | null {
  const edits = useAtomValue(queuedRunEdits.atom);
  const isAnswering = useShownDraftKey(threadKey) !== threadKey;
  return threadKey === null || isAnswering ? null : (edits[threadKey] ?? null);
}

export function useQueuedRunEditSaving(threadKey: string | null): boolean {
  const saving = useAtomValue(queuedRunEdits.savingAtom);
  return threadKey !== null && threadKey in saving;
}

/**
 * The run started or was cancelled elsewhere. A changed edit goes back into
 * the thread's composer when that is empty; otherwise it is dropped. Either
 * way the thread says so, wherever the user is when it happens.
 */
function exitQueuedRunEdit(threadKey: string, edit: QueuedRunEdit): void {
  const editDraftKey = queuedEditDraftKey(threadKey, edit.runId);
  const editDraft = getComposerDraftSnapshot(editDraftKey);
  const threadDraft = getComposerDraftSnapshot(threadKey);
  // The started message keeps its own attachments, so their chips must not follow the edit back.
  const startedIds = new Set(
    edit.context?.records.flatMap((record) => ("attachmentId" in record ? [record.contextId] : [])),
  );
  const recoveredText = replaceComposerContextReferences(editDraft.text, (ref) =>
    startedIds.has(ref.contextId) ? "" : ref.source,
  );
  const importing = hasComposerAttachmentImports(editDraftKey);
  const editRestorable =
    recoveredText.trim().length > 0 || editDraft.attachments.length > 0 || importing;
  const modelChanged =
    editDraft.modelSelection !== undefined &&
    !Equal.equals(editDraft.modelSelection, edit.modelSelection);
  const recovery = resolveQueuedEditExit({
    editChanged:
      modelChanged ||
      editDraft.text !== edit.originalText ||
      editDraft.attachments.length > 0 ||
      importing ||
      edit.removedExistingAttachment === true,
    // A cleared edit has nothing to put back, so it can only be discarded.
    threadDraftEmpty:
      editRestorable &&
      threadDraft.text.trim().length === 0 &&
      threadDraft.attachments.length === 0 &&
      !hasComposerAttachmentImports(threadKey),
  });
  if (recovery === "kept") {
    if (modelChanged)
      updateComposerDraftSettings(threadKey, { modelSelection: editDraft.modelSelection });
    // The merge publishes the draft before writing it, so a failed write only delays persistence to the next one.
    mergeComposerDraftContent(threadKey, {
      text: recoveredText,
      attachments: editDraft.attachments,
      ...(editDraft.context ? { context: editDraft.context } : {}),
    }).catch((error: unknown) => {
      console.warn("[queued-run-edit] could not persist the recovered edit", error);
    });
    moveComposerAttachmentImports(editDraftKey, threadKey);
  }
  clearComposerDraft(editDraftKey, { deferAttachmentCleanup: recovery === "kept" });
  if (recovery === "clean") return;
  setThreadComposerError(
    threadKey,
    recovery === "kept"
      ? msg("That message already started. Your edit is back in the composer.")
      : msg("That message already started, so the edit was discarded."),
  );
}

/** `runs` is the thread's runs; the edit ends when its run leaves the queue. */
export function beginQueuedRunEdit(
  threadKey: string,
  edit: QueuedRunEdit,
  runs: QueuedRunsAtom,
): void {
  if (isQueuedRunEditSaving(threadKey)) return;
  const previous = queuedRunEdits.get(threadKey);
  // An edit that waited behind an answer shows first, also when another one was asked for:
  // beginning that one drops what the user has changed here, which they could not see.
  if (revealWaitingEdit(shownDraftKey(threadKey) !== threadKey, previous !== null, closeReply))
    return;
  // Only Save or Cancel ends an edit; opening another would drop what was typed.
  if (previous !== null && previous.runId !== edit.runId) return;
  // The composer moves off the thread draft, so a paste or pick still running for it is dropped.
  abortComposerDraftOperations(threadKey);
  const draftKey = queuedEditDraftKey(threadKey, edit.runId);
  const draftText = stripAttachmentOnlyBootstrapPrompt(edit.originalText);
  const withoutVoice = withoutVoiceReferences(draftText, edit.context, edit.existingAttachments);
  const originalText = restoreTrailingTokenSpace(withoutVoice, (text) => [
    ...collectComposerInlineTokens(text, { findMath: markdownMathRanges }),
    ...collectComposerModelMentions(text).filter((mention) => /\s/u.test(text[mention.end] ?? "")),
  ]);
  clearComposerDraft(draftKey);
  setComposerDraftText(draftKey, originalText);
  if (edit.modelSelection && !edit.followsThreadSelection)
    updateComposerDraftSettings(draftKey, { modelSelection: edit.modelSelection });
  setComposerDraftContext(
    draftKey,
    withoutVoice === draftText
      ? edit.context
      : referencedComposerContext(originalText, edit.context),
  );
  queuedRunEdits.begin(
    threadKey,
    { ...edit, originalText },
    { runs, onRunLeftQueue: exitQueuedRunEdit },
  );
}

export function removeQueuedRunEditAttachment(threadKey: string, attachmentId: string): void {
  const edit = queuedRunEdits.get(threadKey);
  if (edit === null) return;
  // Its chip goes too, or the saved message keeps a reference to an attachment it no longer has.
  removeComposerDraftAttachment(queuedEditDraftKey(threadKey, edit.runId), attachmentId);
  queuedRunEdits.update(threadKey, (edit) => ({
    ...edit,
    removedExistingAttachment: true,
    existingAttachments: edit.existingAttachments.filter(
      (attachment) => attachment.id !== attachmentId,
    ),
  }));
}

export function endQueuedRunEdit(
  threadKey: string,
  options?: { readonly deferAttachmentCleanup?: boolean },
): void {
  if (isQueuedRunEditSaving(threadKey)) return;
  const edit = queuedRunEdits.get(threadKey);
  if (edit === null) return;
  clearComposerDraft(queuedEditDraftKey(threadKey, edit.runId), options);
  queuedRunEdits.end(threadKey);
}

/**
 * Claims the open edit for a save; while it runs, the save's result decides the
 * edit's fate. Null when there is no edit or a save is already in flight.
 */
export const startQueuedRunEditSave = queuedRunEdits.startSave;
