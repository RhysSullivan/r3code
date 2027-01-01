import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { createOpenReply } from "@t3tools/client-runtime/state/open-reply";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  readDraftSelection,
  saveDraftSelection,
} from "@t3tools/client-runtime/composer-editor/selection";
import { createReplyTextEditor } from "@t3tools/client-runtime/state/reply-text";
import { chatDraftKey } from "@t3tools/client-runtime/state/reply-draft-key";
import { appAtomRegistry } from "./registry.ts";
import {
  draftImportsPending,
  moveDraftAttachments,
  readDraftAttachments,
} from "./composerAttachments.ts";
import {
  clearComposerDraft,
  composerDraftsAtom,
  composerDraftsReadyAtom as composerDraftsLoadedAtom,
  moveComposerDraft,
  readComposerDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "./composerDrafts.ts";

const editors = new Map<string, () => void>();
export function registerDraftEditor(key: string, flush: () => void) {
  editors.set(key, flush);
  return () => {
    if (editors.get(key) === flush) editors.delete(key);
  };
}

export function flushDraftEditor(key: string) {
  editors.get(key)?.();
}

const hasComposerDraftOperations = draftImportsPending;
const getComposerDraftSnapshot = (key: string) => {
  flushDraftEditor(key);
  return { text: readComposerDraft(key).text, attachments: readDraftAttachments(key) };
};
const moveComposerDraftContent = (from: string, to: string) => {
  const thread = parseScopedThreadKey(chatDraftKey(from));
  if (!thread) return;
  const { text } = readComposerDraft(from);
  const caret = readDraftSelection(from, text);
  if (caret) saveDraftSelection(to, text, caret);
  Atom.batch(() => {
    moveComposerDraft(from, to);
    moveDraftAttachments(from, to, thread.environmentId);
  });
};
export const { insertComposerCitation, changeComposerCitation } = createReplyTextEditor({
  read: (key) => {
    flushDraftEditor(key);
    const { text } = readComposerDraft(key);
    return { text, end: readDraftSelection(key, text)?.end ?? text.length };
  },
  write: (key, text, at) => {
    saveDraftSelection(key, text, { start: at, end: at });
    setComposerDraftText(key, text);
  },
});
export const {
  shownDraftKey,
  closeReply,
  openReply,
  quoteInFull,
  replyInstead,
  showReplyDraft,
  showUnsentReply,
  keepReply,
  closeReplyAtEnd,
  dropUntouchedAnswer,
  answeredIn,
  shownDraftKeyAtom,
} = createOpenReply({
  appAtomRegistry,
  composerDraftsAtom,
  composerDraftsLoadedAtom,
  waitForComposerDraftsLoaded,
  getComposerDraftSnapshot,
  hasComposerDraftOperations,
  clearComposerDraft,
  moveComposerDraftContent,
  insertComposerCitation,
  setComposerDraftText,
});
const NO_DRAFT_KEY_ATOM = Atom.make<string | null>(null);
export const useShownDraftKey = (threadKey: string | null): string | null =>
  useAtomValue<string | null>(
    threadKey === null ? NO_DRAFT_KEY_ATOM : shownDraftKeyAtom(threadKey),
  );
