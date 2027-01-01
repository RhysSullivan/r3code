import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment, UploadChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { withoutRemovedScreenshots } from "../queuedRunEdit.ts";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  isImageReferencesOnly,
  collectComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
export function referencedComposerContext(text: string, context?: OrchestrationMessageContext) {
  if (!context) return undefined;
  const ids = new Set(collectComposerContextReferences(text).map((ref) => ref.contextId));
  for (const record of context.records) {
    if (
      ids.has(record.contextId) &&
      record.kind === "preview-annotation" &&
      "screenshotContextId" in record &&
      record.screenshotContextId
    ) {
      ids.add(record.screenshotContextId);
    }
  }
  const records = context.records.filter((record) => ids.has(record.contextId));
  if (records.length === 0) return undefined;
  return records.length === context.records.length ? context : { version: 1 as const, records };
}

/** Uploads change attachment ids; keep context bindings attached to the same ordered file. */
export function uploadedComposerContext(
  context: OrchestrationMessageContext | undefined,
  drafts: readonly { readonly id: string }[],
  uploaded: readonly { readonly id?: string | undefined }[],
): OrchestrationMessageContext | undefined {
  if (!context) return undefined;
  const ids = new Map(drafts.map((draft, index) => [draft.id, uploaded[index]?.id]));
  return {
    version: 1,
    records: context.records.map((record) =>
      "attachmentId" in record
        ? { ...record, attachmentId: ids.get(record.attachmentId) ?? record.attachmentId }
        : record,
    ),
  };
}

export function serializeComposerMessageForServer(
  composerText: string,
  context: OrchestrationMessageContext | undefined,
): { text: string; context?: OrchestrationMessageContext } {
  const text = isImageReferencesOnly(composerText)
    ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT
    : composerText;
  return { text, ...(context ? { context } : {}) };
}
export interface QueuedRunEdit {
  readonly modelSelection?: ModelSelection;
  readonly followsThreadSelection?: boolean;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly originalText: string;
  /** Includes files whose chips the user deleted; read `keptQueuedEditAttachments` instead. */
  readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext;
  /** Removing a server attachment changes the message even when the draft looks untouched. */
  readonly removedExistingAttachment?: true;
}

const attachmentIdsInContext = (context: OrchestrationMessageContext | undefined) =>
  new Set(
    context?.records.flatMap((record) => ("attachmentId" in record ? [record.attachmentId] : [])),
  );

// The composer reads the kept list on every keystroke; the edit's own text never changes.
const startedChipIds = new WeakMap<QueuedRunEdit, ReadonlySet<string>>();

/**
 * A server file that had a chip in the original text is dropped while the draft's context holds
 * no record for it, as a draft drops its own files, and kept again once such a record is back.
 * Images outlive their chips, as in a draft and on web.
 */
export function keptQueuedEditAttachments(
  edit: QueuedRunEdit,
  draftContext: OrchestrationMessageContext | undefined,
): ReadonlyArray<ChatAttachment> {
  let started = startedChipIds.get(edit);
  if (started === undefined) {
    started = attachmentIdsInContext(referencedComposerContext(edit.originalText, edit.context));
    startedChipIds.set(edit, started);
  }
  const live = attachmentIdsInContext(draftContext);
  const kept = edit.existingAttachments.filter(
    (attachment) =>
      attachment.type !== "file" || !started.has(attachment.id) || live.has(attachment.id),
  );
  // Keep the array identity while nothing is dropped so the strip sees no change.
  return kept.length === edit.existingAttachments.length ? edit.existingAttachments : kept;
}

/** Attachments replace wholesale; resend kept server attachments with uploads in composer order. */
export function resolveQueuedEditPayload(input: {
  readonly edit: QueuedRunEdit;
  readonly draftContext: OrchestrationMessageContext | undefined;
  readonly draftAttachments: ReadonlyArray<{ readonly id: string }>;
  readonly uploaded: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
}): {
  readonly attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
  readonly context: OrchestrationMessageContext | undefined;
} {
  const attachments = [
    ...keptQueuedEditAttachments(input.edit, input.draftContext),
    ...input.uploaded,
  ];
  const rebound = uploadedComposerContext(
    input.draftContext,
    input.draftAttachments,
    input.uploaded,
  );
  const liveIds = new Set(
    attachments.flatMap((attachment) =>
      "id" in attachment && attachment.id ? [attachment.id] : [],
    ),
  );
  const records = withoutRemovedScreenshots(
    (rebound?.records ?? []).filter(
      (record) => !("attachmentId" in record) || liveIds.has(record.attachmentId),
    ),
  );
  // An omitted context keeps the message's old records, so clearing the last one is sent explicitly.
  const clearsRecords = records.length === 0 && (input.edit.context?.records.length ?? 0) > 0;
  return {
    attachments,
    context: records.length > 0 || clearsRecords ? { version: 1, records } : undefined,
  };
}
