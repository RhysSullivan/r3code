import { PUSH_REPLY_ACTION } from "@t3tools/client-runtime/push/notification-payload";
import { PUSH_REPLY_CATEGORY } from "@t3tools/contracts/chatNotification";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { m } from "../../i18n/messages.ts";
import type { AppLink } from "../../navigation/appLinks.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { sendPushReply } from "../../state/threadOutbox.ts";
import { requestThreadAnswer } from "../thread/threadAnswer.ts";
import { createNotificationResponseHandler } from "./notificationResponse.logic.ts";

/** Opens what a tapped alert is about, and sends what the user wrote back in one. */
export function installNotificationResponses(open: (link: AppLink) => void): () => void {
  const platform = t3Platform();
  platform.setNotificationResponseListener(
    createNotificationResponseHandler({
      open,
      answer: requestThreadAnswer,
      sendReply: sendPushReply,
    }),
  );
  if (Platform.OS !== "ios") return () => {};

  platform.offerNotificationReply(
    PUSH_REPLY_CATEGORY,
    PUSH_REPLY_ACTION,
    m(msg({ context: "verb, button" })`Reply`),
    m(msg({ context: "verb, sends the message" })`Send`),
  );
  const clearBadge = () => void platform.clearBadge().catch(() => undefined);
  clearBadge();
  return onAppStateChange((state) => {
    if (state === "active") clearBadge();
  });
}
