import * as Schema from "effect/Schema";

import { ThreadId, TurnItemId } from "./baseSchemas.ts";
import { NotificationNeed } from "./notificationNeed.ts";
import { OrchestrationV2ProjectedTurnItem } from "./orchestrationV2.ts";
import { ResponsibilityId, Snooze } from "./responsibility.ts";
import { alsoInProjects } from "./topicProjectSlug.ts";
import { WorkDoneId } from "./workDone.ts";

/**
 * One thing a project's captain finished for the user, as the messages in its chat that say so.
 * Nothing is copied: the items are the chat's own, so both places show the same message.
 */
export const WorkDoneEntry = Schema.Struct({
  id: WorkDoneId,
  /** The chat its messages are in. */
  threadId: ThreadId,
  /** What its latest news is, in one line of the agent's own. Older entries have none. */
  title: Schema.optionalKey(Schema.String),
  /** What the captain said, what the user wrote back and the answers, oldest first. */
  items: Schema.Array(OrchestrationV2ProjectedTurnItem),
  /**
   * Set when the latest news answers a reply of the user. `itemId` is that news among `items`, which
   * can be a plain message of the agent, and `replyId` what the user had written.
   */
  answer: Schema.optionalKey(
    Schema.Struct({
      itemId: TurnItemId,
      replyId: Schema.optionalKey(TurnItemId),
      /** There is none, and `title` says why. */
      isMissing: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** The captain has said it is on its way, and nothing more. */
  isInProgress: Schema.optionalKey(Schema.Literal(true)),
  /** What it was done for, in the same project. */
  responsibilities: Schema.optionalKey(Schema.Array(ResponsibilityId)),
  ...alsoInProjects,
  /** The user cleared it from Activity, or replied to it. Newer news brings it back only if they must act on it, or if something they had as good broke. */
  settledAt: Schema.optionalKey(Schema.String),
  /** When the user took it back out of the settled ones, which puts it on top. */
  unsettledAt: Schema.optionalKey(Schema.String),
  snoozed: Schema.optionalKey(Snooze),
  /** The agent stopped there, until the user replies or settles it. */
  waits: Schema.optionalKey(Schema.Literal(true)),
  /** What it needs from the user, until they did something about it. */
  needs: Schema.optionalKey(NotificationNeed),
  createdAt: Schema.String,
  /** When the captain last had news. Entries are listed by it, newest first. */
  updatedAt: Schema.String,
});
export type WorkDoneEntry = typeof WorkDoneEntry.Type;

export const WorkDonePage = Schema.Struct({
  entries: Schema.Array(WorkDoneEntry),
  /** Send it back as `before` for older entries. Absent on the last page. */
  next: Schema.optionalKey(Schema.String),
});
export type WorkDonePage = typeof WorkDonePage.Type;

/** `active` has the snoozed ones too, on top, so that a client can bring each back at its time. */
/**
 * How something in Notifications came to be settled when the user did not settle it there: they
 * wrote an answer, its agent asked again or needs none, or they dealt with the same question in
 * another place.
 */
export const SettledAs = Schema.Literals(["answered", "replaced", "elsewhere"]);
export type SettledAs = typeof SettledAs.Type;

export const WorkDoneList = Schema.Literals(["active", "settled"]);
export type WorkDoneList = typeof WorkDoneList.Type;

/** Where an entry stands in its list, newest first. */
export const workDoneListedAt = (
  {
    updatedAt,
    settledAt,
    unsettledAt = "",
    snoozed,
  }: Pick<WorkDoneEntry, "updatedAt" | "settledAt" | "unsettledAt" | "snoozed">,
  list: WorkDoneList | undefined,
): string => {
  if (list === undefined) return updatedAt;
  if (list === "settled") return settledAt ?? updatedAt;
  return [unsettledAt, snoozed?.until ?? ""].reduce(
    (latest, time) => (time > latest ? time : latest),
    updatedAt,
  );
};

export const WORK_DONE_PAGE_SIZE = 20;
