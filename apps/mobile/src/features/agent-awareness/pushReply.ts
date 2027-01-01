import { PUSH_REPLY_ACTION } from "@t3tools/client-runtime/push/notification-payload";
import { createPushReplySender } from "@t3tools/client-runtime/push/push-reply";
import { PUSH_REPLY_CATEGORY } from "@t3tools/contracts/chatNotification";
import * as Notifications from "expo-notifications";
import { getMessages, msg } from "gt-react-native";
import { Platform } from "react-native";

import { showUnsentReply } from "../../state/open-reply";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { draftKeyOfQueuedMessage } from "../../state/thread-outbox-model";
import { mergeComposerDraftContent } from "../../state/use-composer-drafts";

/** Lets the user write back in an alert. Sending opens the app, or iOS could stop it before that. */
export async function offerPushReplies(): Promise<void> {
  if (Platform.OS !== "ios") return;
  const m = await getMessages();
  await Notifications.setNotificationCategoryAsync(PUSH_REPLY_CATEGORY, [
    {
      identifier: PUSH_REPLY_ACTION,
      buttonTitle: m(msg({ context: "verb, button" })`Reply`),
      textInput: {
        submitButtonTitle: m(msg({ context: "verb, sends the message" })`Send`),
        placeholder: "",
      },
      options: { opensAppToForeground: true },
    },
  ]);
}

export const sendPushReply = createPushReplySender({
  enqueue: (message) =>
    enqueueThreadOutboxMessage({ ...message, attachments: [], dispatchMode: "steer" }),
  restore: async (message) => {
    const draftKey = draftKeyOfQueuedMessage(message);
    await mergeComposerDraftContent(draftKey, { text: message.text, attachments: [] });
    showUnsentReply(draftKey);
  },
});
