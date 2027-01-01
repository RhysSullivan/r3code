export interface MarkdownMedia {
  readonly alt: string;
  readonly href: string;
  /** Where it is written, which tells apart two of the same. */
  readonly offset: number;
}

export type MarkdownMediaPart =
  | { readonly kind: "markdown"; readonly offset: number; readonly markdown: string }
  | { readonly kind: "row"; readonly offset: number; readonly media: ReadonlyArray<MarkdownMedia> };

const EMBED = /!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"\n]*")?\)/gu;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/u;

const mediaOf = (match: RegExpExecArray, start: number): MarkdownMedia => {
  const [, alt = "", quoted, plain = ""] = match;
  return { alt, href: quoted ?? plain, offset: start + match.index };
};

/** Every picture and clip a message shows, in order. */
export const markdownMedia = (markdown: string): ReadonlyArray<MarkdownMedia> =>
  [...markdown.matchAll(EMBED)].map((match) => mediaOf(match, 0));

const isBlank = (line: string | undefined) => line === undefined || line.trim() === "";

/**
 * Whether a line outside code is a paragraph of nothing but two or more pictures or clips. A client
 * that splits Markdown by itself asks this, so that all draw the same lines side by side.
 */
export const isMarkdownMediaRow = (
  line: string,
  before: string | undefined,
  after: string | undefined,
): boolean =>
  [...line.matchAll(EMBED)].length >= 2 &&
  line.replace(EMBED, "").trim() === "" &&
  isBlank(before) &&
  isBlank(after);

/**
 * Takes out the paragraphs that hold nothing but two or more pictures or clips, for a renderer that
 * draws each on a line of its own: a before and an after are written side by side.
 */
export function splitMarkdownMediaRows(markdown: string): ReadonlyArray<MarkdownMediaPart> {
  const parts: MarkdownMediaPart[] = [];
  const lines = markdown.split("\n");
  let text: string[] = [];
  let textOffset = 0;
  let offset = 0;
  let fence: string | null = null;
  const flush = () => {
    const joined = text.join("\n");
    if (joined.trim() !== "")
      parts.push({ kind: "markdown", offset: textOffset, markdown: joined });
    text = [];
  };
  for (const [index, line] of lines.entries()) {
    const start = offset;
    offset += line.length + 1;
    const mark = FENCE.exec(line)?.[1] ?? null;
    if (fence === null ? mark !== null : mark?.startsWith(fence) === true) {
      fence = fence === null ? mark : null;
    }
    if (fence !== null || !isMarkdownMediaRow(line, lines[index - 1], lines[index + 1])) {
      if (text.length === 0) textOffset = start;
      text.push(line);
      continue;
    }
    flush();
    parts.push({
      kind: "row",
      offset: start,
      media: [...line.matchAll(EMBED)].map((match) => mediaOf(match, start)),
    });
  }
  flush();
  return parts;
}
