import type * as DateTime from "effect/DateTime";

/** What is said in pictures, addresses, code and quotes, which is no claim of the captain's own. */
const NOT_ITS_WORDS = [
  /^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1/gmu,
  /`[^`\n]+`/gu,
  /^[ \t]*>.*$/gmu,
  /!\[[^\]\n]*\]\([^)\n]*\)/gu,
  /(?<=\])\([^)\n]*\)/gu,
  /\bhttps?:\/\/\S+/giu,
  /"[^"\n]*"/gu,
  /“[^”\n]*”/gu,
  // An apostrophe has a letter before it.
  /(?<!\w)(?:'(?=\S)[^\n]*?(?<=\S)'|‘[^\n]*?(?<=\S)’)(?!\w)/gu,
];

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_AND_DAY = new RegExp(
  `\\b(?:(${MONTHS})[a-z]*\\.? (\\d{1,2})|(\\d{1,2}) (${MONTHS})[a-z]*)\\b`,
  "iu",
);
const NUMERIC_DATE = /\b(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])(?:\/(?:\d{2}){1,2})?\b/u;
const EARLIER =
  /\b(?:yesterday|last (?:night|week|month|year|spring|summer|autumn|fall|winter)|(?:\d+|an?|one|two|three|four|five|six|seven|several|a few|a couple of) (?:days?|weeks?|months?|years?) (?:ago|earlier|before))\b/iu;

/** The years of the dates in the words, also when only their last two digits are there. */
const years = (words: string) =>
  [...words.matchAll(/\b(?:\d{1,2}\/\d{1,2}\/(?:20)?|(?=20\d\d\b)20)(\d\d)\b/gu)].map(
    ([, year]) => 2_000 + Number(year),
  );

/** Whether the words name a day before today. A date without a year is the latest one there was. */
function namesEarlierDay(words: string, today: DateTime.DateTime.PartsWithWeekday): boolean {
  if (EARLIER.test(words)) return true;
  if (years(words).some((year) => year < today.year)) return true;
  const iso = /\b\d{4}-\d{2}-\d{2}\b/u.exec(words)?.[0];
  if (iso !== undefined) {
    const parts = [today.year, today.month, today.day];
    return iso < parts.map((part) => String(part).padStart(2, "0")).join("-");
  }
  const date = MONTH_AND_DAY.exec(words);
  if (date !== null) {
    const month = MONTHS.split("|").indexOf((date[1] ?? date[4])!.toLowerCase());
    return month + 1 !== today.month || Number(date[2] ?? date[3]) !== today.day;
  }
  const numeric = NUMERIC_DATE.exec(words);
  if (numeric !== null) {
    return Number(numeric[1]) !== today.month || Number(numeric[2]) !== today.day;
  }
  const weekday = WEEKDAYS.findIndex((day) => new RegExp(`\\b${day}\\b`, "iu").test(words));
  return weekday !== -1 && weekday !== today.weekDay;
}

const NEGATED = new RegExp(
  [
    // "is not yet live". What is said not to be something else can still be live.
    /\b(?:not|never|no longer|cannot|without|\w+n['’]t)(?: (?!is\b|are\b)\w+){0,4} $/,
    /\b(?:nothing|none|neither|nobody|no \w+|not (?:all|every\w*|both|much))\b(?: [\w'’]+){0,5} $/,
    /\w+n['’]t (?:think|believe|know|mean|say|claim|suggest|promise|assume|expect|see)\b.* $/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "iu",
);
const NOT_YET = new RegExp(
  [
    /\b(?:once|until|till|unless|if|whether|before|when|whenever|as soon as)(?! (?:is|are)\b)(?: [\w'’]+){1,6} $/,
    /(?:\b(?:will|would|to|can|could|may|might)|['’]ll)(?: \w+)? (?:be|go|put|get|have)(?: [\w'’]+){0,6} $/,
    /\b(?:go|goes|going) $/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "iu",
);
/** "On Dec 28, the list went live." */
const OPENS_WITH_DAY = /^\s*(?:on|in|last|yesterday)\b[^,]*,/iu;
const WENT = /\b(?:went|gone|was|were|been|came|became)\b/iu;
/** `live` as a verb: where something is kept. */
const RESIDES = /\b(?:they|we|you|i|who|people|to|can|could|must|should)$/iu;
/** A word before `live` that makes it say how things are now. */
const STATES =
  /(?:\b(?:is|are|be|been|being|was|were|am|went|gone|came|became|now|already|finally|also|both|all|again|still|just|currently|fully|today|here|stays?|stayed|got|gets?|made|put|pushed|set|takes?|took)|['’](?:s|re|m))$/iu;
/** A word after `live` that does not make it say which thing is meant, as "the live server" does. */
const NO_NOUN =
  /^(?:now|on|at|in|for|since|and|or|but|with|today|again|already|too|as|to|from|here|there|by|everywhere|across|so|because|if|when|after|before|until|this|that|yet|right|just|also|under|over|within|via|through|is|are|was|were|has|have|yesterday|last|tonight)\b/iu;
/** How much of a sentence around the word is read. A long one full of it would take seconds. */
const NEARBY = 200;
/** Said of the thing users have: "it works on the live page". */
const HAS_CHANGED_THERE =
  /\b(?:works?|working|fixed|deployed|shipped|landed|published|released|appears?|shows?)\b[^.!?\n]{0,60}\b(?:on|in) (?:the|your|our) $/iu;

/**
 * Whether a message says that something is live now. When in doubt it does: a captain that is asked
 * for proof can give it, while the user cannot tell a wrong claim from a right one.
 */
export function claimsLive(message: string, today: DateTime.DateTime.PartsWithWeekday): boolean {
  const own = NOT_ITS_WORDS.reduce((text, part) => text.replace(part, " "), message).replace(
    /[*_~]+/gu,
    "",
  );
  for (const [sentence] of own.matchAll(/(?:[^.!?\n]|[.!?](?=\S))+[.!?]?/gu)) {
    if (sentence.endsWith("?")) continue;
    for (const { index, 0: word } of sentence.matchAll(/(?<![\w/.-])live(?![\w/-]|\.\w)/giu)) {
      const before = sentence.slice(Math.max(0, index - NEARBY), index);
      const after = sentence.slice(index + word.length, index + word.length + NEARBY);
      const clause = before.split(/[,;:()—–]|\s-\s|\b(?:and|but|so|because)\b/iu).at(-1)!;
      const [next = ""] = after.split(/[,;:()—–]|\s-\s|\b(?:and|but|so|because)\b/iu);
      if (
        NEGATED.test(clause) ||
        NOT_YET.test(clause) ||
        RESIDES.test(before.trimEnd()) ||
        /^ under\b/iu.test(after)
      )
        continue;
      if (
        WENT.test(clause) &&
        namesEarlierDay([OPENS_WITH_DAY.exec(sentence)?.[0], clause, next].join(" "), today)
      )
        continue;
      const namesWhich =
        /^ [\p{L}\p{N}]/u.test(after) &&
        !NO_NOUN.test(after.trimStart()) &&
        !STATES.test(before.trimEnd());
      if (namesWhich && !HAS_CHANGED_THERE.test(before)) continue;
      return true;
    }
  }
  return false;
}
