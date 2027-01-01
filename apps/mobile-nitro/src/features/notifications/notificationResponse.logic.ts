import {
  type AnswerAlert,
  createNotificationResponseRouter,
  type PushReply,
} from "@t3tools/client-runtime/push/notification-payload";

import { type AppLink, parseAppLink } from "../../navigation/appLinks.ts";

/** Android hands over only what was sent along with the notification. */
function parseNotificationResponse(json: string): object | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  return "notification" in value
    ? value
    : { notification: { request: { content: { data: value } } } };
}

/** Takes what the native side has of a tapped alert, or of a reply in one. */
export function createNotificationResponseHandler(options: {
  readonly open: (link: AppLink) => void;
  readonly answer: AnswerAlert;
  readonly sendReply: (reply: PushReply) => Promise<void>;
}): (json: string) => void {
  const routeResponse = createNotificationResponseRouter({ answer: options.answer });
  const handledResponses = new Map<string, Promise<void> | undefined>();
  return (json) => {
    const response = parseNotificationResponse(json);
    if (response === null) return;
    void routeResponse({
      handledResponses,
      response,
      navigate: (deepLink) => {
        const link = parseAppLink(deepLink);
        if (link !== null) options.open(link);
      },
      sendReply: options.sendReply,
    })?.catch((error: unknown) => {
      console.error("[notifications] a reply was not saved", error);
    });
  };
}
