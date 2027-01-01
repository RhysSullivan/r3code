import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { goesOnAfter } from "@t3tools/client-runtime/message-openings";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { hasAssistantCitation } from "@t3tools/shared/assistantCitations";

import { composerDraftContentChanged } from "../components/chat/composerSend.logic";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import {
  chatOfTarget,
  composerDraftHasUserContent,
  composerTargetKey,
  followOtherTabs,
  isReplyDraftRef,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  isUnwrittenReply,
  moveComposerDraft,
  type ReplyDraftRef,
  useComposerDraftStore,
} from "../composerDraftStore";

const replyDraftRef = (
  { environmentId, threadId }: ScopedThreadRef,
  quote: ResponseContextRecord,
): ReplyDraftRef => ({ environmentId, threadId, replyMessageId: quote.citation.messageId });

/**
 * Shows the chat's own draft again. The reply stays as it is, also an empty one: a picture or a
 * dictation for it can still be on its way.
 */
export function closeReply() {
  if (useComposerDraftStore.getState().openReply === null) return;
  useComposerDraftStore.setState({ openReply: null });
}

/** Shows what the user had begun to write to this message, or an empty box to answer it in. */
export function placeReply(chatRef: ScopedThreadRef, quote: ResponseContextRecord) {
  closeReply();
  const target = replyDraftRef(chatRef, quote);
  const drafts = useComposerDraftStore.getState();
  followOtherTabs(target);
  // Begun in the chat's own draft, as before replies had drafts of their own.
  const own = drafts.getComposerDraft(chatRef);
  if (own?.replyTo?.citation.messageId === target.replyMessageId) {
    moveComposerDraft(chatRef, target);
  }
  const draft = drafts.getComposerDraft(target);
  if (!draft?.replyTo && !hasAssistantCitation(draft?.prompt ?? "")) {
    drafts.setReplyTo(target, quote);
  }
  useComposerDraftStore.setState({ openReply: { target, quote } });
}

/**
 * The user picked a message to reply to in the chat. What they had written to another one goes
 * along, unless they had begun to answer this one before. False where the chat's own draft takes it.
 */
export function replyInstead(
  shown: ScopedThreadRef | ReplyDraftRef,
  quote: ResponseContextRecord,
): boolean {
  const drafts = useComposerDraftStore.getState();
  const target = replyDraftRef(shown, quote);
  followOtherTabs(target);
  const begun = drafts.getComposerDraft(target);
  const hasBegun =
    countPreparingComposerImages(composerTargetKey(target)) > 0 ||
    (composerDraftHasUserContent(begun) && !isUnwrittenReply(begun));
  if (isReplyDraftRef(shown)) {
    if (!hasBegun) {
      moveComposerDraft(shown, target);
      drafts.setReplyTo(target, quote);
    }
  } else if (
    !hasBegun ||
    composerDraftHasUserContent(drafts.getComposerDraft(shown)) ||
    countPreparingComposerImages(composerTargetKey(shown)) > 0
  ) {
    return false;
  }
  placeReply(shown, quote);
  return true;
}

/**
 * For a reply that could not be sent and is back in its draft. It shows again, unless the user has
 * begun something else in the chat since: what they type next is not for that message.
 */
export function showUnsentReply(
  target: ComposerThreadTarget,
  chatDraftAtSend: ComposerThreadDraftState | null,
) {
  const drafts = useComposerDraftStore.getState();
  if (drafts.openReply?.target !== target) return;
  const chatDraft = drafts.getComposerDraft(chatOfTarget(target));
  const isEmpty =
    !composerDraftHasUserContent(chatDraft) && !composerDraftHasUserContent(chatDraftAtSend);
  if (!isEmpty && composerDraftContentChanged(chatDraftAtSend, chatDraft)) closeReply();
}

let shownChat: string | null = null;

/** Another chat came on screen, so the message opened in the one before is not answered any more. */
export function closeReplyOnLeaving(openChat: string) {
  const left = shownChat;
  shownChat = openChat;
  if (left !== openChat) closeReplyIn(left);
}

/** The user opened this chat itself, and not one of its messages. */
export function closeReplyIn(chat: string | null) {
  const { openReply } = useComposerDraftStore.getState();
  if (openReply !== null && scopedThreadKey(openReply.target) === chat) closeReply();
}

/**
 * Takes the reply away again once the user went on to the end of its chat without writing a word.
 * What they write there is about what is new, unless nothing is.
 */
export function closeReplyAtEnd(
  openChat: string,
  readRows: () => Parameters<typeof goesOnAfter>[0],
) {
  const drafts = useComposerDraftStore.getState();
  const { openReply } = drafts;
  if (
    openReply === null ||
    scopedThreadKey(openReply.target) !== openChat ||
    countPreparingComposerImages(composerTargetKey(openReply.target)) > 0
  )
    return;
  const draft = drafts.getComposerDraft(openReply.target);
  // Who looked up what they reply to means to reply to it, which made it a record of their own.
  if (
    draft?.replyTo === openReply.quote &&
    isUnwrittenReply(draft) &&
    goesOnAfter(readRows(), openReply.quote.citation.messageId)
  )
    closeReply();
}
