import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { chatDraftKey, isReplyDraftKey, replyDraftKey } from "./replyDraftKey.ts";
import { isUnwrittenReply } from "./replyText.ts";
import { goesOnAfter } from "../messageOpenings.ts";
import { responsibilityDraft } from "../responsibilities.ts";
import type { ThreadStructureVisibleTurnItem } from "./models.ts";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { hasAssistantCitation, leadingAssistantCitation } from "@t3tools/shared/assistantCitations";
import * as Atom from "effect/reactivity/Atom";

interface ReplyDrafts {
  readonly appAtomRegistry: AtomRegistry.AtomRegistry;
  readonly composerDraftsAtom: Atom.Atom<Readonly<Record<string, unknown>>>;
  readonly composerDraftsLoadedAtom: Atom.Atom<boolean>;
  waitForComposerDraftsLoaded: () => Promise<void>;
  getComposerDraftSnapshot: (key: string) => Parameters<typeof isUnwrittenReply>[0];
  hasComposerDraftOperations: (key: string) => boolean;
  clearComposerDraft: (key: string) => void;
  moveComposerDraftContent: (from: string, to: string) => void;
  insertComposerCitation: (key: string, citation: AssistantCitation) => boolean;
  setComposerDraftText: (key: string, text: string) => void;
}
export function createOpenReply(drafts: ReplyDrafts) {
  /** The message the user opened to answer it, as from a notification. Not saved. */
  interface OpenReply {
    readonly draftKey: string;
  }

  const openReplyAtom = Atom.make<OpenReply | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("mobile:open-reply"),
  );
  /** The one the user looked up, who then means to reply to it. */
  let kept: OpenReply | null = null;

  /** Whether there is something of the user's in a draft, or on its way into it. */
  const isBegun = (draftKey: string) => {
    const draft = drafts.getComposerDraftSnapshot(draftKey);
    return (
      drafts.hasComposerDraftOperations(draftKey) ||
      draft.attachments.length > 0 ||
      (draft.text.trim() !== "" && !(isReplyDraftKey(draftKey) && isUnwrittenReply(draft)))
    );
  };

  /** Moves a draft to where the user has begun nothing yet. */
  function moveInto(from: string, draftKey: string) {
    if (isBegun(draftKey)) return;
    drafts.clearComposerDraft(draftKey);
    drafts.moveComposerDraftContent(from, draftKey);
  }

  /** Once it is sent, stashed or taken away it leaves no draft and is over. */
  const shownDraftKeyAtom = Atom.family((threadKey: string) =>
    Atom.make((get) => {
      const draftKey = get(openReplyAtom)?.draftKey;
      return draftKey !== undefined &&
        chatDraftKey(draftKey) === threadKey &&
        get(drafts.composerDraftsAtom)[draftKey] !== undefined
        ? draftKey
        : threadKey;
    }),
  );

  /** The draft a chat's composer shows: the answer that is open, or else the chat's own. */
  const shownDraftKey = (threadKey: string): string =>
    drafts.appAtomRegistry.get(shownDraftKeyAtom(threadKey));

  let latestOpening = 0;

  /**
   * Shows the chat's own draft again. The answer stays as it is, also an empty one: a picture for it
   * can still be on its way. Given a draft, only if that is the one still open.
   */
  function closeReply(draftKey?: string): void {
    // Nor may one show that still waits for the saved drafts.
    if (draftKey === undefined) latestOpening += 1;
    const open = drafts.appAtomRegistry.get(openReplyAtom);
    if (open === null || (draftKey !== undefined && open.draftKey !== draftKey)) return;
    drafts.appAtomRegistry.set(openReplyAtom, null);
  }

  function showReply(threadKey: string, question: AssistantCitation) {
    const draftKey = replyDraftKey(threadKey, question.messageId);
    // Begun in the chat's own draft, as before answers had drafts of their own.
    const { quote } = leadingAssistantCitation(drafts.getComposerDraftSnapshot(threadKey).text);
    if (quote?.citation.messageId === question.messageId) {
      moveInto(threadKey, draftKey);
    }
    if (!hasAssistantCitation(drafts.getComposerDraftSnapshot(draftKey).text)) {
      drafts.insertComposerCitation(draftKey, question);
    }
    drafts.appAtomRegistry.set(openReplyAtom, { draftKey });
  }

  /** Shows what the user had begun to write to this message, or an empty box to answer it in. */
  function openReply(threadKey: string, question: AssistantCitation): void {
    closeReply();
    const opening = latestOpening;
    if (drafts.appAtomRegistry.get(drafts.composerDraftsLoadedAtom)) {
      showReply(threadKey, question);
      return;
    }
    // Right after the start, what was begun before is not read yet.
    void drafts.waitForComposerDraftsLoaded().then(
      () => {
        if (opening === latestOpening) showReply(threadKey, question);
      },
      () => undefined,
    );
  }

  /**
   * The message has loaded that until now was quoted by the title of its alert. What the user has
   * written meanwhile stays. Where they have sent it, or are elsewhere, there is nothing left to do.
   */
  function quoteInFull(threadKey: string, question: AssistantCitation, title: string): void {
    const draftKey = replyDraftKey(threadKey, question.messageId);
    if (shownDraftKey(threadKey) !== draftKey) return;
    const { quote } = leadingAssistantCitation(drafts.getComposerDraftSnapshot(draftKey).text);
    if (quote?.citation.messageId === question.messageId && quote.citation.text === title) {
      drafts.insertComposerCitation(draftKey, question);
    }
  }

  /**
   * The user picked a message to reply to in the chat. What they had written to another one goes
   * along, unless they had begun to answer this one before.
   */
  function replyInstead(shownKey: string, question: AssistantCitation): boolean {
    const threadKey = chatDraftKey(shownKey);
    const draftKey = replyDraftKey(threadKey, question.messageId);
    if (shownKey === draftKey) return drafts.insertComposerCitation(draftKey, question);
    if (isBegun(draftKey) && (isReplyDraftKey(shownKey) || !isBegun(shownKey))) {
      openReply(threadKey, question);
      return true;
    }
    if (!isReplyDraftKey(shownKey)) return drafts.insertComposerCitation(shownKey, question);
    if (!drafts.insertComposerCitation(shownKey, question)) return false;
    moveInto(shownKey, draftKey);
    drafts.appAtomRegistry.set(openReplyAtom, { draftKey });
    return true;
  }

  /** Shows an answer the user has begun, if this is the draft of one. */
  function showReplyDraft(draftKey: string): void {
    if (isReplyDraftKey(draftKey)) drafts.appAtomRegistry.set(openReplyAtom, { draftKey });
  }

  /** For a message that could not be sent and is back in its draft. */
  function showUnsentReply(draftKey: string): void {
    // Whatever the user has begun or opened since is not for that message.
    if (drafts.appAtomRegistry.get(openReplyAtom) === null && !isBegun(chatDraftKey(draftKey))) {
      showReplyDraft(draftKey);
    }
  }

  function keepReply(): void {
    kept = drafts.appAtomRegistry.get(openReplyAtom);
  }

  /**
   * Takes the reply away again once the user went on to the end of its chat without writing a word.
   * What they write there is about what is new, unless nothing is.
   */
  function closeReplyAtEnd(
    threadKey: string,
    readRows: () => ReadonlyArray<ThreadStructureVisibleTurnItem>,
  ): void {
    const open = drafts.appAtomRegistry.get(openReplyAtom);
    if (open === null || open === kept || chatDraftKey(open.draftKey) !== threadKey) return;
    if (drafts.hasComposerDraftOperations(open.draftKey)) return;
    const draft = drafts.getComposerDraftSnapshot(open.draftKey);
    const { quote } = leadingAssistantCitation(draft.text);
    if (
      quote !== null &&
      isUnwrittenReply(draft) &&
      goesOnAfter(readRows(), quote.citation.messageId)
    ) {
      closeReply();
    }
  }

  /** Takes back what a list put in a chat's box, if the user left without adding anything to it. */
  function dropUntouchedAnswer(draftKey: string): void {
    const { text } = drafts.getComposerDraftSnapshot(draftKey);
    if (isReplyDraftKey(draftKey)) {
      if (isUnwrittenReply(drafts.getComposerDraftSnapshot(draftKey))) closeReply(draftKey);
      return;
    }
    const next = responsibilityDraft(text, null);
    if (next !== text) drafts.setComposerDraftText(draftKey, next);
  }

  /** Which message a chat's draft answers apart from its own, for when it cannot be sent. */
  const answeredIn = (draftKey: string): MessageId | undefined => {
    if (!isReplyDraftKey(draftKey)) return undefined;
    return leadingAssistantCitation(drafts.getComposerDraftSnapshot(draftKey).text).quote?.citation
      .messageId;
  };
  return {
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
  };
}
