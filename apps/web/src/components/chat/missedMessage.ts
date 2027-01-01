import { missedMessageText } from "@t3tools/client-runtime/thread-message-jump";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../ui/toast";

/** Says that the message somebody opened a chat for is no longer in it. */
export async function reportMissedMessage(isShown: boolean, gone = true) {
  const m = await getMessages();
  toastManager.add({
    type: "warning",
    title: gone
      ? m(missedMessageText(isShown))
      : m(msg("Could not load the original message. Try again.")),
  });
}
