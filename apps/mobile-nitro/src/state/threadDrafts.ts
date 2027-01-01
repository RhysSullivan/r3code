import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { questionAttachmentDraftPrefix } from "@t3tools/client-runtime/state/question-attachment-draft-key";
import { queuedEditDraftKey } from "@t3tools/client-runtime/state/queued-edit-draft-key";
import { chatDraftKey } from "@t3tools/client-runtime/state/reply-draft-key";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { globalVoiceSession } from "../features/voice/voiceSession.ts";
import {
  attachmentImportKeysAtom,
  clearDraftAttachments,
  draftAttachmentKeysAtom,
} from "./composerAttachments.ts";
import {
  clearComposerDraft,
  composerDraftsAtom,
  forgetNewChatTarget,
  reviewCommentDraftKey,
  waitForComposerDraftsLoaded,
} from "./composerDrafts.ts";
import { appAtomRegistry } from "./registry.ts";
import { clearReviewComments } from "./reviewComments.ts";

/** For a chat that is deleted: its draft, begun answers and edits, their files and its comments. */
export async function clearThreadDrafts(ref: ScopedThreadRef): Promise<void> {
  await waitForComposerDraftsLoaded();
  const threadKey = scopedThreadKey(ref);
  const edits = queuedEditDraftKey(threadKey, "");
  const questions = questionAttachmentDraftPrefix(ref.environmentId, ref.threadId);
  const keys = new Set([
    ...Object.keys(appAtomRegistry.get(composerDraftsAtom)),
    ...appAtomRegistry.get(draftAttachmentKeysAtom),
    ...appAtomRegistry.get(attachmentImportKeysAtom),
  ]);
  // Dictation goes on behind other screens, and would write into the draft again.
  const { ownerKey } = globalVoiceSession.getSnapshot();
  if (ownerKey !== null) keys.add(ownerKey);
  for (const key of keys) {
    if (
      chatDraftKey(key) !== threadKey &&
      key !== reviewCommentDraftKey(ref) &&
      !key.startsWith(edits) &&
      !key.startsWith(questions)
    ) {
      continue;
    }
    globalVoiceSession.cancel(key);
    clearComposerDraft(key);
    forgetNewChatTarget(key);
    clearDraftAttachments(key, ref.environmentId);
  }
  clearReviewComments(ref);
}
