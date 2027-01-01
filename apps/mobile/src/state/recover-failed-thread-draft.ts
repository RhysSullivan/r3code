import { createFailedThreadDraftRecovery } from "@t3tools/client-runtime/state/outbox-delivery";
import { abortComposerDraftOperations } from "./composerDraftOperations";
import { restoredNewTaskDraftKey } from "./new-task-draft-key";
import {
  appendComposerDraftAttachments,
  clearComposerDraftContent,
  flushComposerDrafts,
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

export const recoverFailedThreadDraft = createFailedThreadDraftRecovery({
  restoredNewTaskDraftKey,
  getComposerDraftSnapshot,
  abortComposerDraftOperations,
  mergeComposerDraftContent,
  updateComposerDraftSettings,
  appendComposerDraftAttachments,
  flushComposerDrafts,
  clearComposerDraftContent,
});
