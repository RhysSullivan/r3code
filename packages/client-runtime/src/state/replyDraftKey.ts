import type { MessageId } from "@t3tools/contracts/baseSchemas";

/** What the user writes to answer one message has a draft of its own, beside its chat's. */
const REPLY_DRAFT_MARKER = "~reply~";

export const replyDraftKey = (threadKey: string, messageId: MessageId): string =>
  `${threadKey}${REPLY_DRAFT_MARKER}${messageId}`;

export const isReplyDraftKey = (draftKey: string): boolean => draftKey.includes(REPLY_DRAFT_MARKER);

/** The draft of the chat itself, which keeps the model and the other settings of all its drafts. */
export function chatDraftKey(draftKey: string): string {
  const end = draftKey.indexOf(REPLY_DRAFT_MARKER);
  return end === -1 ? draftKey : draftKey.slice(0, end);
}
