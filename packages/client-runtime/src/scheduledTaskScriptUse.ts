// oxlint-disable effecttsgo/global-date -- the device's local calendar, outside any Effect.
import {
  reportedScheduledRunStatus,
  type ScheduledTask,
  type ScheduledTaskScriptUse,
} from "@t3tools/contracts/scheduledTask";
import { msg, part, select, type M, type Msg } from "gt-i18n";

import { type ElapsedUnit, formatRelativeTimeSentence } from "./relativeTime.ts";

const wokeAgo = ({ unit, count }: ElapsedUnit): string | Msg =>
  msg`Woke an agent ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }}m ago`,
      hours: part`${{ count }}h ago`,
      other: part`${{ count }}d ago`,
    },
  )}`;

type TaskState = Pick<
  ScheduledTask,
  | "lastRunAt"
  | "lastRunStatus"
  | "lastRunError"
  | "lastRunQueued"
  | "lastRunInProgress"
  | "scriptUse"
>;

interface Clock {
  readonly now: number;
  /** The user's choice of clock. Absent: what their language uses. */
  readonly hour12?: boolean | undefined;
}

const timeOf = (iso: string, { hour12 }: Clock) =>
  new Date(iso).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    ...(hour12 === undefined ? {} : { hour12 }),
  });

/** The date of another day, or null today. */
const dateOf = (iso: string, { now }: Clock) => {
  const date = new Date(iso);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return null;
  return date.toLocaleDateString([], {
    month: "long",
    day: "numeric",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
};

const momentOf = (iso: string, clock: Clock) =>
  [dateOf(iso, clock), timeOf(iso, clock)].filter((text) => text !== null).join(", ");

/**
 * The state to show for a task's last run. "never" stands for nothing to say: a failure is old news
 * once a later check has looked and found nothing.
 */
export function shownScheduledRunStatus(task: TaskState) {
  const status = reportedScheduledRunStatus(task);
  const { scriptUse: use, lastRunAt } = task;
  return status === "failed" &&
    use?.lastCheckResult === "nothing_new" &&
    use.retryAt === undefined &&
    use.lastCheckedAt !== null &&
    lastRunAt !== null &&
    Date.parse(use.lastCheckedAt) > Date.parse(lastRunAt)
    ? "never"
    : status;
}

/** One line on how a task's gate script is doing: when it looked, what came of it, what it used. */
export function describeScriptUse(use: ScheduledTaskScriptUse, clock: Clock, resolve: M): string {
  const { lastCheckedAt, lastCheckResult: result } = use;
  const time = lastCheckedAt === null ? "" : momentOf(lastCheckedAt, clock);
  return [
    lastCheckedAt === null
      ? resolve(msg("Not checked yet"))
      : result === "nothing_new"
        ? resolve(msg`Last check ${{ time }}: nothing new`)
        : result === "news"
          ? resolve(msg`Last check ${{ time }}: found something`)
          : result === "failed"
            ? resolve(msg`Last check ${{ time }}: failed`)
            : resolve(msg`Last check ${{ time }}`),
    use.lastWokeAt === null
      ? resolve(msg("Has not woken an agent"))
      : formatRelativeTimeSentence(use.lastWokeAt, wokeAgo, resolve, clock.now),
    resolve(
      msg`Today ${{ wakes: use.wakesToday }} of ${{ wakeLimit: use.wakesPerDay }} wake-ups, ${{ questions: use.questionsToday }} of ${{ questionLimit: use.questionsPerDay }} questions`,
    ),
  ].join(" · ");
}

/** What went wrong last with a task, when, and when it is tried again. */
export function describeScheduledTaskError(
  task: TaskState,
  clock: Clock,
  resolve: M,
): string | null {
  const { lastRunAt, lastRunError: error, lastRunStatus, scriptUse: use } = task;
  const checkError = use?.lastCheckResult === "failed" ? use.lastCheckError : undefined;
  // A check that cannot answer leaves its reason, and who knows of it, where a run leaves its own.
  if (checkError !== undefined && (error === null || error.startsWith(checkError)))
    return error ?? checkError;
  if (lastRunStatus !== "failed" || lastRunAt === null) return error;
  const date = dateOf(lastRunAt, clock);
  const failed =
    date === null
      ? resolve(msg`Last run failed at ${{ time: timeOf(lastRunAt, clock) }}`)
      : resolve(msg`Last run failed on ${{ date }}`);
  const retryAt = use?.retryAt;
  return [
    error === null ? `${failed}.` : `${failed}: ${error}${/[.!?]$/.test(error) ? "" : "."}`,
    ...(retryAt !== undefined && Date.parse(retryAt) > clock.now
      ? [resolve(msg`Next try ${{ time: momentOf(retryAt, clock) }}.`)]
      : []),
  ].join(" ");
}
