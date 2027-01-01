import type { HighlightedLines } from "@t3tools/client-runtime/work-log/code-highlighter";
import type { TerminalSpan } from "@t3tools/shared/terminalOutput";

export interface OutputSpan {
  readonly text: string;
  readonly style?: TerminalSpan["style"];
  /** Points above the paragraph this span starts. */
  readonly gap?: number;
}

/** Neighbors of one color become one span, so a long script stays few of them. */
export function highlightedSpans(lines: HighlightedLines, fallback: string): OutputSpan[] {
  const spans: Array<{ text: string; style: { color: string } }> = [];
  const add = (text: string, color: string) => {
    const last = spans.at(-1);
    if (last !== undefined && (last.style.color === color || text.trim() === "")) last.text += text;
    else spans.push({ text, style: { color } });
  };
  lines.forEach((line, index) => {
    if (index > 0) add("\n", fallback);
    for (const token of line) add(token.content, token.color ?? fallback);
  });
  return spans;
}

/** The first `count` lines of what the spans hold. */
export function firstLines(spans: ReadonlyArray<OutputSpan>, count: number): OutputSpan[] {
  const kept: OutputSpan[] = [];
  let left = count;
  for (const span of spans) {
    const lines = span.text.split("\n");
    if (lines.length > left) {
      kept.push({ ...span, text: lines.slice(0, left).join("\n") });
      return kept;
    }
    kept.push(span);
    left -= lines.length - 1;
  }
  return kept;
}
