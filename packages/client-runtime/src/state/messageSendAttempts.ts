import { translatableError } from "../errors/translatable.ts";
import { msg } from "gt-i18n";
import type { MessageId } from "@t3tools/contracts/baseSchemas";

export function createMessageSendAttempts() {
  /**
   * Waiting messages the server may have even though no answer came: "sent" left during this run of
   * the app, "restored" were saved by an earlier run, which may have sent them.
   */
  const attempts = new Map<MessageId, "sent" | "restored">();

  function noteMessageSent(messageId: MessageId): void {
    attempts.set(messageId, "sent");
  }

  function noteMessageRestored(messageId: MessageId): void {
    if (!attempts.has(messageId)) attempts.set(messageId, "restored");
  }

  function messageSendAttempt(messageId: MessageId): "sent" | "restored" | undefined {
    return attempts.get(messageId);
  }

  function forgetMessageSend(messageId: MessageId): void {
    attempts.delete(messageId);
  }
  return { noteMessageSent, noteMessageRestored, messageSendAttempt, forgetMessageSend };
}

export const messageAlreadyStarted = () =>
  translatableError(msg("The agent already has this message."));

export async function withdrawWaitingMessage(
  attempt: "sent" | "restored" | undefined,
  isConnected: () => boolean,
  withdraw: () => Promise<string>,
) {
  if (attempt === undefined) return;
  if (!isConnected()) {
    // A message restored while offline stays editable; most were never sent.
    if (attempt === "restored") return;
    throw translatableError(
      msg("The message may already have been sent. Try again once T3 Code reconnects."),
    );
  }
  if ((await withdraw()) === "started") throw messageAlreadyStarted();
}
