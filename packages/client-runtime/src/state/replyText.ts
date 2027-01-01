import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import {
  collectAssistantCitations,
  leadingAssistantCitation,
  expandAssistantCitationsForProvider,
  serializeAssistantCitation,
  withAssistantCitation,
  withOneAssistantCitation,
  withoutAssistantCitations,
} from "@t3tools/shared/assistantCitations";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
/** True while a draft is nothing but the message it replies to. */
export function isUnwrittenReply(draft: {
  readonly text: string;
  readonly attachments: readonly unknown[];
}): boolean {
  const { quote, length } = leadingAssistantCitation(draft.text);
  return (
    quote !== null &&
    quote.citation.comment === undefined &&
    draft.text.slice(length).trim() === "" &&
    draft.attachments.length === 0
  );
}

/** Of several quotes, as in older drafts and pasted text, one stays, above the text. */
export function replyingToOne(text: string, previous?: string): string {
  const one = withOneAssistantCitation(text, previous).text;
  const [quote] = one === text ? [] : collectAssistantCitations(one);
  return quote === undefined
    ? text
    : withAssistantCitation(
        one.slice(0, quote.start) + one.slice(quote.end).replace(/^ /u, ""),
        quote.citation,
      ).text;
}

export function createReplyTextEditor({
  read,
  write,
}: {
  read: (key: string) => { text: string; end: number };
  write: (key: string, text: string, at: number) => void;
}) {
  function moveComposerDraftText(
    draftKey: string,
    { text, at }: { readonly text: string; readonly at: number },
  ): boolean {
    if (text === read(draftKey).text) return true;
    if (!assistantCitationDraftWithinLimit(text)) return false;
    write(draftKey, text, at);
    return true;
  }

  /** Makes the draft a reply to this, instead of to anything else, and leaves what the user wrote. */
  function insertComposerCitation(draftKey: string, citation: AssistantCitation): boolean {
    const { text, end } = read(draftKey);
    return moveComposerDraftText(draftKey, withAssistantCitation(text, citation, end));
  }

  /** Changes or removes the quote a draft begins with. False if the draft would get too long. */
  function changeComposerCitation(draftKey: string, citation: AssistantCitation | null): boolean {
    const { text, end } = read(draftKey);
    if (citation === null)
      return moveComposerDraftText(draftKey, withoutAssistantCitations(text, { at: end }));
    const { length } = leadingAssistantCitation(text);
    const lead = `${serializeAssistantCitation(citation)} `;
    return moveComposerDraftText(draftKey, {
      text: lead + text.slice(length),
      at: lead.length + Math.max(0, end - length),
    });
  }

  return { insertComposerCitation, changeComposerCitation };
}
export function assistantCitationDraftWithinLimit(text: string): boolean {
  return (
    text.length <= PROVIDER_SEND_TURN_MAX_INPUT_CHARS &&
    expandAssistantCitationsForProvider(text).length <= PROVIDER_SEND_TURN_MAX_INPUT_CHARS
  );
}
