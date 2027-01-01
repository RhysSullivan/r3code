import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";
import { ResponsibilityId } from "./responsibility.ts";
import { WorkDoneId } from "./workDone.ts";

/** What one row of Activity stands for: a message can report work and hold a question. */
const targets = {
  workDone: Schema.Array(WorkDoneId),
  responsibilities: Schema.Array(ResponsibilityId),
};

/** UTC, so that times compare as text. */
export const ActivityTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/),
);

/**
 * Settling or snoozing a row of Activity. It never touches the chat the message is in, and settling
 * a question is not an answer to it. `unsettle` brings one back on top, and `restore` takes a
 * settling back as if it had not been.
 */
export const ActivityChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snooze"), until: ActivityTime, ...targets }),
  Schema.Struct({ type: Schema.Literals(["settle", "unsettle", "restore", "wake"]), ...targets }),
]);
export type ActivityChange = typeof ActivityChange.Type;

/** What of a project is out of Activity's way. Servers that cannot settle its rows send none. */
export const ActivityOverview = Schema.Struct({
  /** When each piece of snoozed work comes back. */
  snoozed: Schema.Array(Schema.String),
  settledCount: NonNegativeInt,
});
export type ActivityOverview = typeof ActivityOverview.Type;
