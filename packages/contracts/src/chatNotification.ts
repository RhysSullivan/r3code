import * as Schema from "effect/Schema";

import { ActivityTime } from "./activityChange.ts";
import { RuntimeRequestId, ThreadId, TurnItemId } from "./baseSchemas.ts";
import { NotificationNeed } from "./notificationNeed.ts";
import { Snooze } from "./responsibility.ts";
import { WorkDoneId } from "./workDone.ts";
import { WorkDoneList, WorkDonePage } from "./workDoneEntry.ts";

/**
 * A card of T3 Code itself that waits for the user in a chat: a question, an approval, a sign-in.
 * It is answered in the chat alone. What the user does with this row never answers it.
 */
const NotificationCardFields = {
  requestId: RuntimeRequestId,
  threadId: ThreadId,
  /** Where the chat shows it. */
  itemId: Schema.NullOr(TurnItemId),
  /** What it asks, as far as it says. */
  text: Schema.String,
  title: Schema.optionalKey(Schema.String),
  updatedAt: Schema.String,
  settledAt: Schema.optionalKey(Schema.String),
  unsettledAt: Schema.optionalKey(Schema.String),
  snoozed: Schema.optionalKey(Snooze),
};
export const NotificationCard = Schema.Struct({
  ...NotificationCardFields,
  kind: Schema.Literals(["question", "approval", "sign-in"]),
});
export type NotificationCard = typeof NotificationCard.Type;

/**
 * What waits for the user without a card in a chat. `action`: something they do outside of T3 Code,
 * such as opening a sign-in link. `blocked`: a turn ended because it was not allowed to go on.
 * `workflow`: a workflow asks them something, or is paused until they start it again. Its row works
 * as a card's does, under an id of its own.
 */
export const NotificationWait = Schema.Struct({
  ...NotificationCardFields,
  kind: Schema.Literals(["action", "blocked", "workflow"]),
  /** The run of a workflow, which has no chat. `threadId` then only stands for it. */
  run: Schema.optionalKey(Schema.Struct({ id: Schema.String, title: Schema.String })),
  /** Where its kind alone does not say it. */
  needs: Schema.optionalKey(NotificationNeed),
});
export type NotificationWait = typeof NotificationWait.Type;

export const ChatNotificationQuery = Schema.Struct({
  list: WorkDoneList,
  before: Schema.optionalKey(Schema.String),
});
export type ChatNotificationQuery = typeof ChatNotificationQuery.Type;

/** What the user's ordinary chats have for them: what agents sent, and the cards that wait. */
export const ChatNotificationPage = Schema.Struct({
  ...WorkDonePage.fields,
  /** Those of the asked list that belong between these entries. */
  cards: Schema.Array(NotificationCard),
  /** Apart from the cards, because an older app cannot read a list with a kind it does not know. */
  waits: Schema.optionalKey(Schema.Array(NotificationWait)),
  /** What the chats of all of these are called. */
  chats: Schema.Array(Schema.Struct({ threadId: ThreadId, title: Schema.String })),
  /** How many of all of these are settled, whichever list was asked for. */
  settledCount: Schema.Int,
});
export type ChatNotificationPage = typeof ChatNotificationPage.Type;

const targets = {
  /** What agents sent. */
  sent: Schema.Array(WorkDoneId),
  /** Of cards and of what waits without one. */
  cards: Schema.Array(RuntimeRequestId),
};
export const ChatNotificationChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snooze"), until: ActivityTime, ...targets }),
  Schema.Struct({
    type: Schema.Literals(["settle", "unsettle", "restore", "wake"]),
    ...targets,
  }),
]);
export type ChatNotificationChange = typeof ChatNotificationChange.Type;

/** What an iPhone offers to do with an alert about a message: write back right there. */
export const PUSH_REPLY_CATEGORY = "t3-reply";

/** How this alert is known on a phone, where newer word on the same thing takes its place. */
const PushAlertId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));

const WindowId = Schema.NonEmptyString.check(Schema.isMaxLength(64));

/** The user just did something in T3 Code: clicked, typed or scrolled, not only left it open. */
export const UserPresence = Schema.Struct({
  on: Schema.Literals(["computer", "phone"]),
  /** Where on a computer. It gets what comes next, if it asked for `AlertOffer`s. */
  window: Schema.optionalKey(WindowId),
  /** What of a chat they just had in front of them, and not only that they opened it. */
  sees: Schema.optionalKey(
    Schema.Struct({
      threadId: ThreadId,
      /** Messages by the ids their notifications open them with, and cards by their request. */
      ids: Schema.Array(Schema.String.check(Schema.isMaxLength(500))).check(
        Schema.isMaxLength(100),
      ),
    }),
  ),
});
export type UserPresence = typeof UserPresence.Type;

/** Which window wants what comes while the user is in it. */
export const AlertOfferRequest = Schema.Struct({ window: WindowId });
/** Something new for the user, whose phone stays quiet if the window takes it. */
const AlertOffer = Schema.Struct({
  type: Schema.Literal("offer"),
  key: Schema.String,
  title: Schema.String,
  body: Schema.optionalKey(Schema.String),
  /** Absent for a workflow, which has no chat. */
  threadId: Schema.optionalKey(ThreadId),
  messageId: Schema.optionalKey(Schema.String),
  needsUser: Schema.Boolean,
});
export type AlertOffer = typeof AlertOffer.Type;
export const AlertOfferEvent = Schema.Union([
  AlertOffer,
  /**
   * What it was offered and still waits for the user. They saw the rest, here or elsewhere, or are
   * done with it. Also the first thing a window hears.
   */
  Schema.Struct({ type: Schema.Literal("open"), keys: Schema.Array(Schema.String) }),
]);
export type AlertOfferEvent = typeof AlertOfferEvent.Type;
/** A window can show it, which alone does not mean that the user sees it. */
export const AlertTake = Schema.Struct({ window: WindowId, key: Schema.String });
export type AlertTake = typeof AlertTake.Type;
/** False when the phone has it by now, as after the computer slept. */
export const AlertTaken = Schema.Struct({ isYours: Schema.Boolean });
export type AlertTaken = typeof AlertTaken.Type;

/** An iPhone that wants an alert for what comes into Notifications while it is not in use. */
export const PushDevice = Schema.Struct({
  token: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{2}){16,128}$/i)),
  /** Which of Apple's services its build is signed for. */
  service: Schema.Literals(["sandbox", "production"]),
  bundleId: Schema.String.check(Schema.isMaxLength(255)),
  /**
   * The same for every app of ours on one iPhone, of which only one is alerted. An app that leaves
   * it out counts as on a phone of its own.
   */
  phone: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(64))),
  /** The alerts of this machine that it still shows. */
  shown: Schema.Array(PushAlertId).check(Schema.isMaxLength(200)),
  /** Where the phone is, which is where its night is. */
  timeZone: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});
export type PushDevice = typeof PushDevice.Type;

export const PushDeviceResult = Schema.Struct({
  /** False when the machine cannot send to this build. */
  registered: Schema.Boolean,
  /** Those of `shown` that nothing waits for any more. */
  dismiss: Schema.Array(PushAlertId),
});
export type PushDeviceResult = typeof PushDeviceResult.Type;
