/** What an entry of a project's list is about, for finding it in what the captain wrote. */
export interface MessageSubject {
  readonly title: string;
  readonly note?: string | undefined;
  /** The question the user is to answer about it. */
  readonly question?: string | undefined;
}

/** Words that say nothing about what a text is about. */
const COMMON_WORDS = new Set(
  "about all and any are but can did does for from get has have her him his how into its just let more not now off one our out over see she that the their them then there they this was were what when which who will with you your".split(
    " ",
  ),
);

export const wordsOf = (text: string): ReadonlySet<string> =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
      (word) => !COMMON_WORDS.has(word),
    ),
  );

export const sharedWords = (left: ReadonlySet<string>, right: ReadonlySet<string>) => {
  let count = 0;
  for (const word of left) if (right.has(word)) count += 1;
  return count;
};

export const plainMarkdown = (markdown: string) =>
  markdown
    .replace(/^\s*(?:[-+*]|\d+\.)\s+/gmu, "")
    .replace(/!?\[([^\]\n]{0,200})\]\([^)\s]{0,2000}\)/gu, "$1")
    .replace(/https?:\/\/\S+/gu, "")
    .replace(/[*`#>]+/gu, "");

const MAX_QUESTION_CHARS = 200;

/** Words for the reader to say to someone else, such as `Ask them: "Why was it declined?"`. */
const isQuoted = (question: string) =>
  (question.match(/"/gu)?.length ?? 0) % 2 === 1 ||
  question.lastIndexOf("“") > question.lastIndexOf("”");

/** The questions a message asks. A dot inside a name such as `example.com` ends no sentence. */
export const questionsIn = (markdown: string): ReadonlyArray<string> =>
  (plainMarkdown(markdown).match(/(?:[^.!?\n。！？]|[.!](?=[^\s.!?])){4,}[?？]/gu) ?? [])
    .map((question) => question.replace(/^["”]?[\s\-:;,]+/u, ""))
    .filter((question) => question.length <= MAX_QUESTION_CHARS && !isQuoted(question));

const about = ({ title, note = "" }: MessageSubject) => wordsOf(`${title}\n${note}`);

/** Whether a question is about this, and not just asked in the same message. */
const isQuestionAbout = (question: string, subject: MessageSubject) => {
  const title = wordsOf(subject.title);
  const words = wordsOf(question);
  return (
    sharedWords(title, words) >= Math.min(2, title.size) || sharedWords(about(subject), words) >= 3
  );
};

/**
 * The line of a message that is about this, as the user reads it. Null when that is the message as
 * a whole, which then opens at its top.
 */
export function passageAbout(markdown: string, subject: MessageSubject): string | null {
  const lines = markdown
    .split("\n")
    .filter((line) => !/^\s*(?:!\[|\||```)/u.test(line))
    .map((line) => plainMarkdown(line).trim())
    .filter((line) => line !== "");
  const [first] = lines;
  if (first === undefined || lines.length < 2) return null;
  const { question } = subject;
  const asked =
    question === undefined || !isQuestionAbout(question, subject)
      ? undefined
      : lines.find((line) => line.includes(question));
  if (asked !== undefined) return asked === first ? null : asked;
  const title = wordsOf(subject.title);
  const all = about(subject);
  const score = (line: string) => {
    const words = wordsOf(line);
    return sharedWords(title, words) + sharedWords(all, words);
  };
  const best = lines.reduce((left, right) => (score(right) > score(left) ? right : left));
  return score(best) < 3 || score(first) * 2 >= score(best) ? null : best;
}

/** Where a line of `passageAbout` is in the text a view shows. */
export function findPassage(
  shown: string,
  passage: string,
): { readonly start: number; readonly end: number } | null {
  // A view may show a link, a formula or a mention in the line in its own way.
  for (const length of [passage.length, 80, 40, 24]) {
    const start = shown.indexOf(passage.slice(0, length).trimEnd());
    if (start !== -1 && length <= passage.length) {
      const lineEnd = shown.indexOf("\n", start);
      return { start, end: lineEnd === -1 ? shown.length : lineEnd };
    }
  }
  return null;
}
