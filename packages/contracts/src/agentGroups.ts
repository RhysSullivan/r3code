import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { ActivityTime } from "./activityChange.ts";
import { EnvironmentId, MessageId, ThreadId } from "./baseSchemas.ts";
import { NotificationNeed } from "./notificationNeed.ts";
import { Snooze } from "./responsibility.ts";
import { SettledAs, WorkDoneList } from "./workDoneEntry.ts";

/** Agent group chats are made by the server alone, which gives their ids this start. */
const AGENT_GROUP_THREAD_PREFIX = "group:";
/** A chat agents share. Posts are stored in it like messages, but no agent runs in it. */
export const isAgentGroupThread = (threadId: string | null | undefined): boolean =>
  threadId?.startsWith(AGENT_GROUP_THREAD_PREFIX) === true;

export const AGENT_GROUP_POST_PREFIX = "message:group-post:";
/** A post an agent wrote. The user's own are ordinary messages. */
export const isAgentGroupPost = (messageId: string): boolean =>
  messageId.startsWith(AGENT_GROUP_POST_PREFIX);

/** What agents write to mention the user. No agent gets this handle. */
export const AGENT_GROUP_USER_HANDLE = "user";

/** The handles a text names with `@`, lower-cased. */
export const mentionedHandles = (text: string): ReadonlySet<string> =>
  new Set(
    [...text.matchAll(/(?<![\w@/.-])@([a-z0-9][a-z0-9-]*)/giu)].map((match) =>
      match[1]!.toLowerCase().replace(/-+$/u, ""),
    ),
  );

/** An agent mentioned the user in this group chat, and they have not opened it since. */
export const awaitsMentionedUser = (thread: {
  readonly userMentionedAt?: string | undefined;
  readonly lastVisitedAt?: DateTime.Utc | null | undefined;
}): boolean =>
  thread.userMentionedAt !== undefined &&
  (thread.lastVisitedAt == null ||
    Date.parse(thread.userMentionedAt) > DateTime.toEpochMillis(thread.lastVisitedAt));

export const AgentGroupMember = Schema.Struct({
  threadId: ThreadId,
  /** The linked environment its thread is in. Absent for a thread of the group's own. */
  environmentId: Schema.optionalKey(EnvironmentId),
  /** What others write after `@`. */
  handle: Schema.String,
});
export type AgentGroupMember = typeof AgentGroupMember.Type;

export const AgentGroupSummary = Schema.Struct({
  /** The chat that holds the posts. */
  threadId: ThreadId,
  name: Schema.String,
  purpose: Schema.String,
  /** Only its members can find or read it, and search never shows it. */
  private: Schema.Boolean,
  createdAt: Schema.String,
  lastPostAt: Schema.String,
  /** The newest post, cut to a line. */
  lastPost: Schema.optionalKey(Schema.Struct({ from: Schema.String, text: Schema.String })),
  closed: Schema.Boolean,
  /** What the group settled, as the agent that closed it put it. */
  outcome: Schema.optionalKey(Schema.String),
  members: Schema.Array(AgentGroupMember),
});
export type AgentGroupSummary = typeof AgentGroupSummary.Type;

export const AgentGroupListQuery = Schema.Struct({
  /** `next` of the page before. */
  before: Schema.optionalKey(Schema.String),
});
export const AgentGroupListResult = Schema.Struct({
  /** Newest post first. */
  groups: Schema.Array(AgentGroupSummary),
  next: Schema.optionalKey(Schema.String),
});
export type AgentGroupListResult = typeof AgentGroupListResult.Type;

export const AgentGroupParams = Schema.Struct({ threadId: ThreadId });

/** One post that mentions the user. */
export const AgentGroupMention = Schema.Struct({
  postId: MessageId,
  /** Who wrote it, taken from the post and not from its text. */
  by: AgentGroupMember,
  text: Schema.String,
  /** The first post on the same thing, when this is the answer or newer word on it. */
  about: Schema.optionalKey(MessageId),
  /** What it is about, in one line of its author's own. Older ones have none. */
  title: Schema.optionalKey(Schema.String),
  /** When it was posted. */
  updatedAt: Schema.String,
  /** The user answered it by quoting it, or settled its row. Never a sign that it was read. */
  settledAt: Schema.optionalKey(Schema.String),
  /** Its author stopped there, until the user answers or settles it. */
  waits: Schema.optionalKey(Schema.Literal(true)),
  /** Something went wrong for the user. */
  isProblem: Schema.optionalKey(Schema.Literal(true)),
  settledAs: Schema.optionalKey(SettledAs),
  /** The post of the user that it answers. */
  answers: Schema.optionalKey(
    Schema.Struct({
      postId: MessageId,
      text: Schema.String,
      /** It got no answer, and `title` says why. */
      isMissing: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
});
export type AgentGroupMention = typeof AgentGroupMention.Type;

/**
 * A row in Notifications: the latest word on one thing that an agent told or asked the user in a
 * group. Times are named as in `WorkDoneEntry`, so `workDoneListedAt` places both in one list. A
 * private group's is for the user's own screens alone: never for search, project files or anything
 * agents read.
 */
export const AgentGroupMentionRow = Schema.Struct({
  threadId: ThreadId,
  name: Schema.String,
  private: Schema.Boolean,
  ...AgentGroupMention.fields,
  /** What it needs from the user. */
  needs: Schema.optionalKey(NotificationNeed),
  /** Where to open the group: at this mention. Machines from before can name an earlier one. */
  openAt: MessageId,
  /** What that one says, for the user's reply to quote. Machines from before this leave it out. */
  openText: Schema.optionalKey(Schema.String),
  unsettledAt: Schema.optionalKey(Schema.String),
  snoozed: Schema.optionalKey(Snooze),
});
export type AgentGroupMentionRow = typeof AgentGroupMentionRow.Type;

export const AgentGroupMentionQuery = Schema.Struct({
  list: WorkDoneList,
  before: Schema.optionalKey(Schema.String),
});
export type AgentGroupMentionQuery = typeof AgentGroupMentionQuery.Type;
export const AgentGroupMentionPage = Schema.Struct({
  /** As they stand in the asked list, newest first; the snoozed ones of `active` lead. */
  mentions: Schema.Array(AgentGroupMentionRow),
  next: Schema.optionalKey(Schema.String),
  /** How many rows are settled, whichever list was asked for. */
  settledCount: Schema.optionalKey(Schema.Int),
});
export type AgentGroupMentionPage = typeof AgentGroupMentionPage.Type;

/**
 * `ActivityChange` for a row of a group, naming the post it shows. It covers that mention alone. It
 * never closes the group, and it is not an answer.
 */
export const AgentGroupMentionChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snooze"), until: ActivityTime, postId: MessageId }),
  Schema.Struct({
    type: Schema.Literals(["settle", "unsettle", "restore", "wake"]),
    postId: MessageId,
  }),
]);
export type AgentGroupMentionChange = typeof AgentGroupMentionChange.Type;

export const AgentGroupMentionChangeResult = Schema.Struct({
  /** False when the row shows a newer mention by now, so nothing was settled or snoozed unseen. */
  changed: Schema.Boolean,
  mention: Schema.NullOr(AgentGroupMentionRow),
});
