import * as Schema from "effect/Schema";

/**
 * What something in Notifications waits for: an answer in words, a yes or no, a sign-in or a code,
 * or something else that the user does themselves. News has none.
 */
export const NotificationNeed = Schema.Literals(["reply", "approve", "sign_in", "act"]);
export type NotificationNeed = typeof NotificationNeed.Type;

/** The same for what waits without a message. */
const CARD_NEEDS = {
  question: "reply",
  approval: "approve",
  "sign-in": "sign_in",
  action: "act",
  blocked: "act",
  workflow: "act",
} as const satisfies Record<string, NotificationNeed>;

export const needOfCard = (card: {
  readonly kind: keyof typeof CARD_NEEDS;
  readonly needs?: NotificationNeed;
}): NotificationNeed => card.needs ?? CARD_NEEDS[card.kind];
