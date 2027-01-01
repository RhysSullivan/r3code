import { type M, msg } from "gt-i18n";

import type { ThreadUserNotification } from "@t3tools/contracts/orchestrationV2";
import type { NotificationNeed } from "@t3tools/contracts/notificationNeed";

import type { ActivityItem } from "./activity.ts";

/** The line of a notification. What waits says what it is, where its own words do not. */
export function activityTitle(
  { card, title, isTitled }: Pick<ActivityItem, "card" | "title" | "isTitled">,
  resolve: M,
): string {
  switch (card) {
    case "approval":
      return title === "" ? resolve(msg("Needs your approval")) : title;
    case "question":
      return title === "" ? resolve(msg("Has a question for you")) : title;
    case "sign-in":
      return title === "" ? resolve(msg("Needs you to sign in")) : title;
    case "action":
      return title === "" ? resolve(msg("Waits for you to do something")) : title;
    case "blocked":
      return resolve(msg("Stopped because something wasn't allowed"));
    case "workflow":
      if (isTitled) return title;
      return title === ""
        ? resolve(msg("Paused until you resume it"))
        : resolve(msg`Paused: ${{ reason: title }}`);
    case undefined:
      return title;
  }
}

/** The one mark on whatever waits for the user, which says what it wants. News has none. */
export function needLabel(need: NotificationNeed, resolve: M): string {
  switch (need) {
    case "reply":
      return resolve(msg({ context: "mark on a notification that waits for an answer" })`Reply`);
    case "approve":
      return resolve(msg({ context: "mark on a notification that waits for a yes" })`Approve`);
    case "sign_in":
      return resolve(msg({ context: "mark on a notification that waits for a sign-in" })`Sign in`);
    case "act":
      return resolve(
        msg({ context: "mark on a notification with something the user has to do" })`To do`,
      );
  }
}

/** The same for those who cannot see it. */
export function needDescription(need: NotificationNeed, resolve: M): string {
  switch (need) {
    case "reply":
      return resolve(msg("Waits for your reply"));
    case "approve":
      return resolve(msg("Waits for your approval"));
    case "sign_in":
      return resolve(msg("Waits for you to sign in"));
    case "act":
      return resolve(msg("Waits for you to do something"));
  }
}

/** What a message in a chat still needs from the user, by what the chat's machine says of it. */
export const needOfMessage = (
  notification: Pick<ThreadUserNotification, "needs"> | undefined,
  messageId: string,
): NotificationNeed | undefined =>
  notification?.needs?.find((need) => need.messageId === messageId)?.kind;
