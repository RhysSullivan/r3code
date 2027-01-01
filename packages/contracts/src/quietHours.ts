import * as Schema from "effect/Schema";

const TimeOfDay = Schema.String.check(Schema.isPattern(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/));
export const QuietHours = Schema.Struct({ from: TimeOfDay, to: TimeOfDay });
export type QuietHours = typeof QuietHours.Type;
/** While the user sets nothing else. */
export const DEFAULT_QUIET_HOURS: QuietHours = { from: "00:00", to: "08:00" };
