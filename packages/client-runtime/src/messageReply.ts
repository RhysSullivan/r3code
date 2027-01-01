import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { plainMarkdown } from "@t3tools/shared/messageSubject";
import { scopedThreadKey } from "./environment/scoped.ts";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import {
  assistantCitationLabel,
  leadingAssistantCitation,
  collectAssistantCitations,
  wordsBesideQuotes,
  splitsSurrogatePair,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import {
  collectComposerContextReferences,
  isAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";

/** What a message replies to, apart from what the user wrote. */
export interface MessageReply {
  /** Unknown when the message came without its context. */
  readonly citation: AssistantCitation | null;
  /** How the message replied to starts, on one line. */
  readonly label: string;
  /** The user's own words. */
  readonly text: string;
}

/**
 * Phones put a quote at the start of the text and the web a reference to one, so either can wait in
 * the queue of any client. Null for a message that replies to nothing.
 */
export function messageReply(
  text: string,
  records: ReadonlyArray<ComposerContextRecord> = [],
): MessageReply | null {
  const { quote, length } = leadingAssistantCitation(text);
  if (quote !== null) {
    const { comment = "" } = quote.citation;
    const citation = withAssistantCitationComment(quote.citation, "");
    const words = text.slice(length);
    return {
      citation,
      label: assistantCitationLabel(citation),
      text: comment && words ? `${comment}\n${words}` : comment || words,
    };
  }
  const reference = collectComposerContextReferences(text)[0];
  if (reference?.start !== 0 || reference.kind !== "response") return null;
  const record = records.find(({ contextId }) => contextId === reference.contextId);
  const citation = record?.kind === "response" && "citation" in record ? record.citation : null;
  return {
    citation,
    label: citation === null ? `${reference.label}…` : assistantCitationLabel(citation),
    text: text.slice(reference.end).replace(/^ /, ""),
  };
}

export interface ReplyReference {
  readonly key: string;
  readonly author: "You" | "Agent";
  readonly preview: string;
  readonly target: (ScopedThreadRef & { readonly messageId: MessageId }) | null;
}

interface OriginalMessage {
  readonly id: MessageId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<{ readonly name: string }> | undefined;
}

export function replyPreview(text: string, attachment?: string): string {
  const plain = plainMarkdown(isAttachmentOnlyBootstrapPrompt(text) ? "" : text.slice(0, 4096))
    .replace(/^\s*\|?\s*:?-{3,}[:| \t-]*$/gmu, "")
    .replace(/^\s*\||\|\s*$/gmu, " ")
    .replace(/\s*\|\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!plain) {
    const fallback = text.includes("![") ? "Image" : "Attachment";
    return attachment || fallback;
  }
  if (plain.length <= 180) return plain;
  return plain.slice(0, splitsSurrogatePair(plain, 180) ? 179 : 180).trimEnd() + "…";
}

/** Separate the references for display only. Copy, editing and delivery keep the source intact. */
export function splitMessageReplies(
  text: string,
  records: ReadonlyArray<ComposerContextRecord> = [],
) {
  const references: ReplyReference[] = [];
  const quotes: Array<{ start: number; end: number; citation: AssistantCitation | null }> =
    collectAssistantCitations(text);
  for (const ref of collectComposerContextReferences(text)) {
    if (ref.kind !== "response") continue;
    const record = records.find(({ contextId }) => contextId === ref.contextId);
    quotes.push({
      start: ref.start,
      end: ref.end,
      citation: record?.kind === "response" && "citation" in record ? record.citation : null,
    });
  }
  if (!quotes.length) return { text, references };
  const seen = new Set<string>();
  let written = "";
  let cursor = 0;
  for (const { start, end, citation } of quotes.sort((a, b) => a.start - b.start)) {
    if (start < cursor) continue;
    const key =
      citation &&
      JSON.stringify([scopedThreadKey(citation), citation.messageId, citation.start, citation.end]);
    if (!key || !seen.has(key)) {
      references.push({
        key: key ?? `missing:${start}`,
        author: "Agent",
        preview: citation ? replyPreview(citation.text) : "Original message unavailable",
        target: citation,
      });
      if (key) seen.add(key);
    }
    written += text.slice(cursor, start);
    cursor = end;
    if (citation?.comment)
      written += citation.comment + (written.trim() || cursor === text.length ? "" : "\n");
    if (text[cursor] === " " && (!written || /\s$/u.test(written))) cursor++;
  }
  return { text: (written + text.slice(cursor)).replace(/^(?:[ \t]*\r?\n)+/u, ""), references };
}

export interface AnswerLink {
  readonly id: MessageId;
  readonly preview: string;
}

export const answerLink = (message: OriginalMessage): AnswerLink => ({
  id: message.id,
  preview: replyPreview(wordsBesideQuotes(message.text), message.attachments?.[0]?.name),
});

interface ConversationMessage extends OriginalMessage {
  readonly runId: string | null;
  readonly role: string;
  readonly context?: { readonly guest?: unknown } | undefined;
  readonly createdBy?: string | undefined;
  readonly scheduledTaskId?: string | undefined;
  readonly senderThreadId?: string | undefined;
}

/** Both timeline formats use a message id for chat, and the tool's item id for send_to_user. */
type ConversationEntry = {
  readonly id: string;
  readonly type?: string;
  readonly kind?: string;
  readonly itemId?: string;
  readonly message?: ConversationMessage | undefined;
  readonly runId?: string | null;
};

/** A notification can answer several turns back. Otherwise the turn ties its last response to
 * the user's prompt or steer. Work rows and messages from another agent never become prompts. */
export function replyOrigins(
  entries: readonly ConversationEntry[],
  notifications: ReadonlyMap<string, readonly AnswerLink[]>,
  activeRun: string | null = null,
) {
  const origins = new Map<string, readonly AnswerLink[]>();
  const prompts = new Map<string, ConversationMessage>();
  const last = new Map<string, string>();
  let previous: string | undefined;
  for (const entry of entries) {
    const kind = entry.kind ?? entry.type;
    if (kind !== "message" && kind !== "sent-message") continue;
    const message = kind === "message" ? entry.message : undefined;
    const id = message?.id ?? entry.itemId ?? entry.id;
    const run = message ? message.runId : entry.runId;
    const exact = notifications.get(id);
    if (exact?.length) {
      // Do not also mark the progress update preceding an identified answer.
      if (run) {
        const prior = last.get(run);
        if (prior) origins.delete(prior);
        last.delete(run);
        if (exact.some((link) => link.id === prompts.get(run)?.id)) prompts.delete(run);
      }
      origins.set(id, exact);
    } else if (message?.role === "user") {
      if (
        run &&
        (!message.createdBy || message.createdBy === "user") &&
        !message.scheduledTaskId &&
        !message.senderThreadId &&
        !message.context?.guest
      ) {
        prompts.set(run, message);
        last.delete(run);
      }
    } else if (
      run &&
      (kind === "sent-message" || (message?.role === "assistant" && run !== activeRun))
    ) {
      // While an agent works, its newest progress note keeps changing. Only its final answer
      // or a message it explicitly sent should pick up the reference.
      const prompt = prompts.get(run);
      if (prompt) {
        const prior = last.get(run);
        if (prior) origins.delete(prior);
        if (
          previous !== prompt.id ||
          prompt.text.includes("](t3-citation:") ||
          prompt.text.includes("](t3-context://v1/response/")
        ) {
          origins.set(id, [answerLink(prompt)]);
          last.set(run, id);
        }
      }
    }
    previous = id;
  }
  return origins;
}

export function sameOrigins(left?: readonly AnswerLink[], right?: readonly AnswerLink[]) {
  return (
    left === right ||
    (left !== undefined &&
      left.length === right?.length &&
      left.every((link, i) => link.id === right[i]?.id && link.preview === right[i]?.preview))
  );
}

function replyToUser(thread: ScopedThreadRef, link: AnswerLink): ReplyReference {
  return {
    key: link.id,
    author: "You",
    preview: link.preview,
    target: { environmentId: thread.environmentId, threadId: thread.threadId, messageId: link.id },
  };
}

export const referenceLabel = (ref: ReplyReference) =>
  ref.target ? `Go to original message from ${ref.author}: ${ref.preview}` : ref.preview;

export function replyReferences(
  thread: ScopedThreadRef,
  quotes: readonly ReplyReference[],
  origins?: readonly AnswerLink[],
) {
  return origins ? [...quotes, ...origins.map((link) => replyToUser(thread, link))] : quotes;
}
