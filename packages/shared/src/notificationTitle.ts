import { plainMarkdown } from "./messageSubject.ts";

/** What fits in the two lines a row has for it. */
export const NOTIFICATION_TITLE_MAX = 60;
/** What agents are told wherever they give one. */
export const NOTIFICATION_TITLE_RULE =
  "One line of about 50 characters, all the user sees at first. Say what it means for them, in everyday words, not only what to do or what changed inside: `Trip can't be booked until you renew your passport`, not `Renew passport`. `Pages open right away now`, not `Latency down to 380 ms`. A question's title is the question: `Can I delete the old photo album?`. No project name, no `Update:`, no teaser.";
/** Shorter than this, a part of a sentence or a question says too little alone. */
const TITLE_MIN = 20;

const oneLine = (text: string) => plainMarkdown(text).replace(/\s+/gu, " ").trim();

/** A dot in a name such as `example.com`, or after an abbreviation, ends no sentence. */
const SENTENCE_END =
  /(?<!\b(?:e\.g|i\.e|vs|approx|Mr|Mrs|Dr|St|No))[.!?。！？]["”’)]?(?=\s+["“(]?[\p{Lu}\p{N}]|\s*$)|[。！？]/u;

const firstSentence = (markdown: string): string => {
  const line = markdown
    .split("\n")
    .filter((candidate) => !/^\s*(?:!\[|\||```)/u.test(candidate))
    .map(oneLine)
    .find((candidate) => candidate !== "");
  if (line === undefined) return "";
  const end = SENTENCE_END.exec(line);
  return end === null ? line : line.slice(0, end.index + end[0].length);
};

/** Where a sentence can stop and still be one. */
const PAUSE = /\s*(?:[,;:](?=\s)|\s[–—-]\s|\s\()\s*|\s(?=(?:and|so|because|which|while)\s)/giu;
/** What follows one of these takes back or limits what came before, so it cannot be left out. */
const LIMITS =
  /^(?:but|except|unless|without|only|not|no|if|until|though|although|however|yet)\b/iu;
/** A sentence that begins like this has its point after the first pause. */
const LEADS_IN =
  /^(?:when|if|after|before|once|while|since|because|as|until|although|though|from|in|on|at|for|with|to|by|every)\b/iu;

const words = (text: string) => text.trim().split(/\s+/u).length;
/** Among the names of a list, or right behind a remark between commas. */
const isInList = (before: string, pause: string, after: string) => {
  const isAnd = /^and\s/iu.test(after);
  const last = /,\s+([^,;:]+)$/u.exec(before)?.[1];
  if ((isAnd || pause.trim() === ",") && last !== undefined && words(last) <= 3) return true;
  const next = /^([^,;:]+?)(?:,|\s+and\s)/iu.exec(after)?.[1];
  return pause.trim() === "," && next !== undefined && words(next) <= 3;
};

/** The part of a sentence that is still true alone, and fits a title if any does. */
const shortened = (sentence: string): string => {
  const skipsFirst = LEADS_IN.test(sentence);
  const ends = [...sentence.matchAll(PAUSE)].flatMap(({ 0: pause, index }, place) => {
    if (index < TITLE_MIN || (skipsFirst && place === 0)) return [];
    const before = sentence.slice(0, index);
    const after = sentence.slice(index + pause.length);
    const isWhole =
      !LIMITS.test(after.replace(/^(?:and|so)\s+/iu, "")) &&
      !/\s(?:even|only|just|not)$/iu.test(before) &&
      !isInList(before, pause, after);
    return isWhole ? [index] : [];
  });
  return sentence.slice(0, ends.findLast((end) => end <= NOTIFICATION_TITLE_MAX) ?? ends[0]);
};

/**
 * A title for a message whose agent gave it none: how it begins, as far as that makes sense alone.
 * Long only where no shorter part of its first sentence would.
 */
export const titleFromText = (markdown: string): string => {
  const sentence = firstSentence(markdown).replace(/(?<=[^.])\.$/u, "");
  return sentence.length <= NOTIFICATION_TITLE_MAX ? sentence : shortened(sentence);
};

/** Whether a title asks something. */
export const isQuestion = (title: string): boolean => /[?？]["”’)]?$/u.test(title.trim());

/** A question is its own title, unless it says too little without what it is about. */
export const titleFromQuestion = (question: string, subject: string): string => {
  const asked = oneLine(question);
  return isQuestion(asked) &&
    asked.length >= TITLE_MIN &&
    asked.length <= NOTIFICATION_TITLE_MAX * 1.5
    ? asked
    : oneLine(subject) || asked;
};

/** `Sorry.` says nothing alone. `The order failed.` does. */
const STATEMENT_MIN = 12;

/** The title of a message whose question is answered: what else it says, if anything. */
export const titleFromStatement = (text: string): string | undefined => {
  let rest = oneLine(text);
  while (rest !== "") {
    const sentence = firstSentence(rest);
    if (sentence === "") return undefined;
    if (!isQuestion(sentence) && sentence.length >= STATEMENT_MIN) return titleFromText(sentence);
    rest = rest.slice(sentence.length).trim();
  }
  return undefined;
};

const LABEL =
  /^(?:update|status|done|fixed|fyi|news|note|notification|question|request|reminder|problem|action needed|action required)\s*(?::|\s[–—-])\s/iu;

/** The title as rows show it. */
export const plainTitle = (title: string): string => oneLine(title).replace(/(?<=[^.])\.$/u, "");

/** What keeps an agent's title from being one, as the end of a sentence. `from` is where it is from. */
export const titleProblem = (title: string | undefined, from?: string): string | undefined => {
  const plain = plainTitle(title ?? "");
  const place = from?.trim().toLowerCase() ?? "";
  if (plain === "") return "it has no `title`";
  if (plain.length > NOTIFICATION_TITLE_MAX) {
    return `its \`title\` has ${plain.length} characters, and a row shows ${NOTIFICATION_TITLE_MAX}`;
  }
  if (LABEL.test(plain)) return "its `title` starts with a label instead of what happened";
  if (
    place !== "" &&
    plain.toLowerCase().startsWith(place) &&
    /^\s*(?::|[–—-]\s)/u.test(plain.slice(place.length))
  ) {
    return "its `title` starts with the project's name, which the row shows anyway";
  }
  return undefined;
};
