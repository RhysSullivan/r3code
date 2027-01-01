import {
  directAlertsShown,
  extractAgentNotificationDeepLink,
} from "@t3tools/client-runtime/push/notification-payload";
import type { Notification, NotificationBehavior } from "expo-notifications";

const SHOW: NotificationBehavior = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
};

const SUPPRESS: NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

const isDirectAlert = (notification: Notification) => directAlertsShown([notification]).length > 0;

export function foregroundNotificationBehavior(
  notification: Notification,
  deepLinkOnScreen: string | null,
): NotificationBehavior {
  const target = extractAgentNotificationDeepLink({ notification });
  if (target !== null && target === deepLinkOnScreen) {
    // The chat is open, but the message may be out of view. It leaves the list once it was seen.
    return isDirectAlert(notification) ? { ...SUPPRESS, shouldShowList: true } : SUPPRESS;
  }
  return SHOW;
}
