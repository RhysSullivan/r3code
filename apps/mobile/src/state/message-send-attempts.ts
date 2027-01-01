import { createMessageSendAttempts } from "@t3tools/client-runtime/state/message-send-attempts";
export const { noteMessageSent, noteMessageRestored, messageSendAttempt, forgetMessageSend } =
  createMessageSendAttempts();
