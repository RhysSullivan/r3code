import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { alsoInProjects, TopicProjectSlug } from "./topicProjectSlug.ts";

/** Short and stable within a project, such as `r12`, because agents repeat it in tool calls. */
export const ResponsibilityId = Schema.String.check(Schema.isPattern(/^r[1-9][0-9]{0,8}$/));
export type ResponsibilityId = typeof ResponsibilityId.Type;

const OPEN_RESPONSIBILITY_STATUSES = [
  "not_picked_up",
  "not_started",
  "in_progress",
  "built",
] as const;
const CLOSED_RESPONSIBILITY_STATUSES = ["done", "dropped"] as const;

/**
 * `not_picked_up` is T3 Code's own: a message the captain neither tracked nor answered. `built` is
 * finished work the user cannot use yet.
 */
const Status = Schema.Literals([
  ...OPEN_RESPONSIBILITY_STATUSES,
  ...CLOSED_RESPONSIBILITY_STATUSES,
]);
export type ResponsibilityStatus = typeof Status.Type;

/** Lists once said themselves that they wait for the user. Notifications alone say that now. */
export const NEEDED_USER = "needs_you";
const PastStatus = Schema.Literals([...Status.literals, NEEDED_USER]);
/** An entry that waited for the user, in a file or on a server from back then, is under way. */
export const ResponsibilityStatus = PastStatus.pipe(
  Schema.decodeTo(
    Status,
    SchemaTransformation.transform({
      decode: (status): ResponsibilityStatus => (status === NEEDED_USER ? "in_progress" : status),
      encode: (status) => status,
    }),
  ),
);

export const isClosedResponsibility = ({ status }: { readonly status: ResponsibilityStatus }) =>
  status === "done" || status === "dropped";

/** A task ends. The other two stay open until the user drops them. */
export const ResponsibilityKind = Schema.Literals(["task", "recurring", "ongoing"]);
export type ResponsibilityKind = typeof ResponsibilityKind.Type;

export const ResponsibilityTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
export const ResponsibilityNote = Schema.String.check(Schema.isMaxLength(1_000));

/** Project folders can be copied between machines, so ids of one say which it is. */
const onEnvironment = { environmentId: Schema.optionalKey(EnvironmentId) };

export const ResponsibilityHandler = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("thread"),
    threadId: ThreadId,
    /** Its title when linked, for when the thread is not loaded. */
    title: Schema.String,
    ...onEnvironment,
  }),
  Schema.Struct({
    type: Schema.Literal("schedule"),
    scheduledTaskId: ScheduledTaskId,
    title: Schema.String,
    ...onEnvironment,
  }),
  Schema.Struct({ type: Schema.Literal("captain") }),
  Schema.Struct({ type: Schema.Literal("user") }),
]);
export type ResponsibilityHandler = typeof ResponsibilityHandler.Type;

/** What the user wrote, kept here so that it outlives the chat. */
export const ResponsibilitySource = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  text: Schema.String,
  sentAt: Schema.String,
  ...onEnvironment,
});
export type ResponsibilitySource = typeof ResponsibilitySource.Type;

/**
 * What the captain last told the user about an entry: the message that asks, reports the result or
 * says where it stands. T3 Code finds it itself, in the turn that changed the entry.
 */
export const ResponsibilityMessage = Schema.Struct({
  /** The id of its turn item, because a captain's messages have none of their own. */
  messageId: MessageId,
  threadId: ThreadId,
  /** How it begins, as plain text on one line. */
  text: Schema.String,
  sentAt: Schema.String,
  /** The entry's status when it was sent. */
  status: ResponsibilityStatus,
  ...onEnvironment,
});
export type ResponsibilityMessage = typeof ResponsibilityMessage.Type;

export const ResponsibilityEvent = Schema.Struct({
  at: Schema.String,
  by: Schema.Literals(["captain", "user", "t3"]),
  type: Schema.Literals(["added", "status", "renamed", "note", "linked"]),
  status: Schema.optionalKey(PastStatus),
  /** The new title, the note, or the title of what was linked. */
  text: Schema.optionalKey(Schema.String),
});
export type ResponsibilityEvent = typeof ResponsibilityEvent.Type;

/** The user put something off. It keeps its status for when it comes back. */
export const Snooze = Schema.Struct({
  until: Schema.String,
  /** When they did. What a thread asks after that is new. */
  at: Schema.String,
});

/** What a list shows. */
export const ResponsibilitySummary = Schema.Struct({
  id: ResponsibilityId,
  title: Schema.String,
  kind: ResponsibilityKind,
  status: ResponsibilityStatus,
  handlers: Schema.Array(ResponsibilityHandler),
  snoozed: Schema.optionalKey(Snooze),
  ...alsoInProjects,
  updatedAt: Schema.String,
});
export type ResponsibilitySummary = typeof ResponsibilitySummary.Type;

/** Both times are UTC, so they compare as text. */
export const isSnoozedResponsibility = (
  { snoozed }: Pick<ResponsibilitySummary, "snoozed">,
  now: string,
) => snoozed !== undefined && snoozed.until > now;

export const Responsibility = Schema.Struct({
  ...ResponsibilitySummary.fields,
  /** Where it stands, in a sentence. */
  note: Schema.optionalKey(Schema.String),
  sources: Schema.Array(ResponsibilitySource),
  message: Schema.optionalKey(ResponsibilityMessage),
  history: Schema.Array(ResponsibilityEvent),
  createdAt: Schema.String,
  closedAt: Schema.optionalKey(Schema.String),
});
export type Responsibility = typeof Responsibility.Type;

/** A project's responsibilities as its list row carries them. */
export const ResponsibilityOverview = Schema.Struct({
  /** Open ones, in the user's order. */
  open: Schema.Array(ResponsibilitySummary),
  closedCount: NonNegativeInt,
  /** Every other project an entry also shows in, closed entries included. */
  linkedTo: Schema.optionalKey(Schema.Array(TopicProjectSlug)),
});
export type ResponsibilityOverview = typeof ResponsibilityOverview.Type;

export const ResponsibilityListResult = Schema.Struct({
  /** Every one in the user's order, closed ones included. */
  responsibilities: Schema.Array(Responsibility),
});
export type ResponsibilityListResult = typeof ResponsibilityListResult.Type;

/** What the user can do by hand. */
export const ResponsibilityUserChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("add"), title: ResponsibilityTitle }),
  Schema.Struct({
    type: Schema.Literal("rename"),
    id: ResponsibilityId,
    title: ResponsibilityTitle,
  }),
  Schema.Struct({
    type: Schema.Literal("move"),
    id: ResponsibilityId,
    targetId: ResponsibilityId,
    placement: Schema.Literals(["before", "after"]),
  }),
  Schema.Struct({
    type: Schema.Literal("close"),
    id: ResponsibilityId,
    status: Schema.Literals(CLOSED_RESPONSIBILITY_STATUSES),
  }),
  Schema.Struct({ type: Schema.Literal("reopen"), id: ResponsibilityId }),
]);
export type ResponsibilityUserChange = typeof ResponsibilityUserChange.Type;
