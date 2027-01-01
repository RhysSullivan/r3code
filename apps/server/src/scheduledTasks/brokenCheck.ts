import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";

// The stored error says who knows, so it survives a restart and Settings shows it.
const UNREPORTED = " Nobody has been told yet.";
const REPORTED = " An agent was told to fix it.";
const HOUR_MS = 3_600_000;
const REPEAT_MS = 24 * HOUR_MS;

export const unreported = (error: string) => error + UNREPORTED;

/** Whether a task's last error is a check that could not answer, not a run that failed. */
export const isBrokenCheck = (error: string | null) =>
  error !== null && (error.endsWith(UNREPORTED) || error.endsWith(REPORTED));

/**
 * Whether a check that answers makes the task's last error out of date. Earlier versions stored
 * "Gate script exited with code 1." for every check that found nothing, without a word on who knows.
 */
export const isOutdatedByAnswer = (error: string | null) =>
  isBrokenCheck(error) || error?.startsWith("Gate script ") === true;

/**
 * What to do about a check that could not answer. One failure can be a computer that was asleep, so
 * an agent hears at the second in a row, or at once when the next try is over an hour away. While
 * it stays broken the agent hears once a day.
 */
export const noteBrokenCheck = (
  reason: string,
  { lastRunAt, lastRunError }: Pick<ScheduledTask, "lastRunAt" | "lastRunError">,
  { now, nextRunAt }: { readonly now: string; readonly nextRunAt: string | null },
): { readonly report: boolean; readonly reason: string; readonly error: string } => {
  const since = (time: string) => Date.parse(now) - Date.parse(time);
  const report = lastRunError?.endsWith(REPORTED)
    ? lastRunAt === null || since(lastRunAt) >= REPEAT_MS
    : isBrokenCheck(lastRunError) || nextRunAt === null || -since(nextRunAt) > HOUR_MS;
  return {
    report,
    reason,
    error: reason + (report || lastRunError?.endsWith(REPORTED) ? REPORTED : UNREPORTED),
  };
};

export const brokenCheckPrompt = (prompt: string, wentWrong: string, wasOnlyRun: boolean) =>
  `The check script of this schedule is broken, so nothing is being watched. Do not do the scheduled work below: its check never answered. Find out why, fix the script, prove it with a run, and save it as the schedule's \`gateScript\` if it changed. If you cannot run commands, have a thread do that. If it cannot be fixed now, tell the user what is not being watched. ${wasOnlyRun ? "This was the schedule's only run, so once the check works, act on its answer yourself." : "You hear about this once a day while it stays broken."}${wentWrong}

The scheduled work, for context only:
${prompt}`;
