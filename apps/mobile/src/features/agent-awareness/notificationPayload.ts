import {
  createNotificationResponseRouter,
  encodeThreadDeepLink,
} from "@t3tools/client-runtime/push/notification-payload";

import { parseActiveThreadPath } from "../keyboard/hardwareKeyboardCommands";
import { requestThreadAnswer } from "../threads/threadAnswer";

export { extractAgentNotificationDeepLink } from "@t3tools/client-runtime/push/notification-payload";

/** Encoded like the links in alerts; navigation paths leave characters such as `:` plain. */
export function threadDeepLinkOnScreen(pathname: string): string | null {
  const thread = parseActiveThreadPath(pathname);
  return thread && encodeThreadDeepLink(thread);
}

export const routeAgentNotificationResponseOnce = createNotificationResponseRouter({
  answer: requestThreadAnswer,
});
