import {
  isClosedResponsibility,
  isSnoozedResponsibility,
  type Responsibility,
} from "@t3tools/contracts/responsibility";

/** A day as the server's clock shows it. Months count from 1, weekdays from 0 for Sunday. */
export interface Today {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekDay: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEK_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEK_DAY = "(?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day";
const MONTH =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b";
const DATE = new RegExp(
  [
    `(?:\\b${WEEK_DAY},? )?\\b(?<month>${MONTH})\\.? (?<day>\\d{1,2})\\b(?:,? (?<year>20\\d{2})\\b)?`,
    `\\b(?:[Ee]arly|[Mm]id|[Ll]ate|[Ii]n|[Bb]y|[Uu]ntil|[Bb]efore)[ -](?<only>${MONTH})(?! \\d{1,2}\\b)(?: (?<onlyYear>20\\d{2})\\b)?`,
    `(?<!\\b(?:last|since) )\\b(?<weekDay>${WEEK_DAY})\\b`,
    "\\b(?:[Tt]omorrow|next (?:week|month|year)|in (?:about |around )?(?:a|one|two|three|four|five|six|\\d+) (?:day|week|month)s?)\\b",
  ].join("|"),
  "gu",
);
/** Words that make a date something to act on. Without one it is only when something takes place. */
const PROMISE =
  /\b(?:I'll|I will|remind\w*|re-?check\w*|check(?:ed|s)? again|follow(?:ing)? up|chas(?:e|ing)|until|by|due|deadline|expir\w+|renew\w*|arriv\w+|deliver\w*|goes? (?:live|out)|comes? (?:with|after)|wait\w*|watch\w*|expected|planned|hasn't)\b/iu;
const WAITING = /\bwaiting (?:for|on|until)\b(?! (?:you|your)\b)[^.;,]*/iu;

const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3)) + 1;

const isLater = (groups: Readonly<Record<string, string | undefined>>, today: Today) => {
  const { month, day, year, only, onlyYear, weekDay } = groups;
  if (month !== undefined) {
    const days = (monthOf(month) - today.month) * 31 + Number(day) - today.day;
    if (year !== undefined) return (Number(year) - today.year) * 372 + days > 0;
    // Notes leave the year out, so a day that looks half a year gone is next year's.
    return days > 0 ? days < 186 : days < -186;
  }
  if (only !== undefined) {
    if (onlyYear !== undefined) {
      return (Number(onlyYear) - today.year) * 12 + monthOf(only) - today.month > 0;
    }
    const months = (monthOf(only) - today.month + 12) % 12;
    return months > 0 && months < 9;
  }
  return weekDay === undefined || WEEK_DAYS.indexOf(weekDay.slice(0, 3)) !== today.weekDay;
};

/** The days after today that a note promises something for, as it writes them. */
const promisedDays = (note: string, today: Today): ReadonlyArray<string> =>
  note
    .replaceAll("’", "'")
    .split(/(?<=[.;!?])\s+/u)
    .filter((sentence) => PROMISE.test(sentence))
    .flatMap((sentence) => [...sentence.matchAll(DATE)])
    .filter((match) => isLater(match.groups ?? {}, today))
    .map(([text]) => text);

/**
 * What an entry's new note promises for later while nothing would act on it, or undefined. It reads
 * plain English, so it is a hint for the captain, who knows whether the date is only a fact. A
 * promise the last note already made is not brought up again.
 */
export const unbackedPromise = (
  entry: Responsibility,
  previousNote: string | undefined,
  {
    today,
    now,
    isScheduled,
    isWorkedOn,
  }: {
    readonly today: Today;
    readonly now: string;
    readonly isScheduled: boolean;
    /** Whether a thread is at it now. Its watch dies with a restart, so it does not cover a later day. */
    readonly isWorkedOn: boolean;
  },
): string | undefined => {
  const { note } = entry;
  if (
    note === undefined ||
    note === previousNote ||
    isClosedResponsibility(entry) ||
    isScheduled ||
    isSnoozedResponsibility(entry, now)
  ) {
    return undefined;
  }
  const isNew = (text: string) => previousNote?.includes(text) !== true;
  return (
    promisedDays(note, today).find(isNew) ??
    (isWorkedOn ? undefined : [WAITING.exec(note)?.[0]].find((text) => text && isNew(text)))
  );
};
