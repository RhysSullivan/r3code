import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";
import { TopicProjectSlug } from "./topicProjectSlug.ts";

/** Short and stable within a project, such as `w12`, because agents repeat it in tool calls. */
export const WorkDoneId = Schema.String.check(Schema.isPattern(/^w[1-9][0-9]{0,8}$/));
export type WorkDoneId = typeof WorkDoneId.Type;

/** A project's finished work as its list row carries it. */
export const WorkDoneOverview = Schema.Struct({
  count: NonNegativeInt,
  latestAt: Schema.String,
  /** The user has seen everything up to here, on any device. */
  seenAt: Schema.optionalKey(Schema.String),
  /** Every other project an entry also shows in. */
  linkedTo: Schema.optionalKey(Schema.Array(TopicProjectSlug)),
});
export type WorkDoneOverview = typeof WorkDoneOverview.Type;

export const WorkDoneSeenRequest = Schema.Struct({
  /** The `updatedAt` of the newest entry the user has seen. */
  seenAt: Schema.String,
});
export type WorkDoneSeenRequest = typeof WorkDoneSeenRequest.Type;
