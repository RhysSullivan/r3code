// oxlint-disable effecttsgo/global-date, effecttsgo/global-console -- the moment iOS hands the reply over, outside any Effect
import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  createAssistantTextSelector,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";

import type { PushReply } from "./notificationPayload.ts";

export interface PushReplyMessage {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly commandId: CommandId;
  /** Where it goes if it cannot be sent: the draft of what it answers, never the chat's own. */
  readonly answers: MessageId | undefined;
  readonly text: string;
  readonly createdAt: string;
}

/** Saves it to be sent like a message from the chat, with a quote of what the alert was about. */
export const createPushReplySender =
  (options: {
    readonly enqueue: (message: PushReplyMessage) => Promise<void>;
    /** For one that could not be kept to be sent. */
    readonly restore: (message: PushReplyMessage) => Promise<void>;
  }) =>
  async (reply: PushReply): Promise<void> => {
    const { alert, environmentId, threadId, messageId, title } = reply;
    // The alert has only the title of the message, which its agent finds by the id.
    const quote = createAssistantTextSelector(title, 0, title.length);
    const text =
      quote === null
        ? reply.text
        : `${serializeAssistantCitation({
            version: 1,
            environmentId,
            threadId,
            messageId,
            ...quote,
          })} ${reply.text}`;
    // iOS can hand over the same reply again after a restart, which must not send it twice.
    const id = `push-reply:${alert}`;
    const message: PushReplyMessage = {
      environmentId,
      threadId,
      messageId: MessageId.make(id),
      commandId: CommandId.make(id),
      answers: quote === null ? undefined : messageId,
      text,
      createdAt: new Date().toISOString(),
    };
    try {
      await options.enqueue(message);
    } catch (error) {
      console.warn("[notifications] could not keep a reply to send", error);
      await options.restore(message);
    }
  };
