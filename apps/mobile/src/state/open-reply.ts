import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { createOpenReply } from "@t3tools/client-runtime/state/open-reply";
import { appAtomRegistry } from "./atom-registry";
import { hasComposerDraftOperations } from "./composerDraftOperations";

import * as composer from "./use-composer-drafts";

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
  get composerDraftsAtom() {
    return composer.composerDraftsAtom;
  },
  get composerDraftsLoadedAtom() {
    return composer.composerDraftsLoadedAtom;
  },
  waitForComposerDraftsLoaded: () => composer.waitForComposerDraftsLoaded(),
  getComposerDraftSnapshot: (key) => composer.getComposerDraftSnapshot(key),
  hasComposerDraftOperations,
  clearComposerDraft: (key) => composer.clearComposerDraft(key),
  moveComposerDraftContent: (from, to) => composer.moveComposerDraftContent(from, to),
  insertComposerCitation: (key, citation) => composer.insertComposerCitation(key, citation),
  setComposerDraftText: (key, text) => composer.setComposerDraftText(key, text),
});
const NO_DRAFT_KEY_ATOM = Atom.make<string | null>(null);
export const useShownDraftKey = (threadKey: string | null): string | null =>
  useAtomValue<string | null>(
    threadKey === null ? NO_DRAFT_KEY_ATOM : shownDraftKeyAtom(threadKey),
  );
