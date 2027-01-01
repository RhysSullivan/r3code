import type { HighlightedLines } from "@t3tools/client-runtime/work-log/code-highlighter";
import {
  commandHighlightLanguage,
  withVisibleControlCharacters,
} from "@t3tools/client-runtime/work-log/command-label";
import {
  isJsonToolText,
  toolArgumentLanguage,
  type toolCallLines,
} from "@t3tools/client-runtime/work-log/item-detail";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

import { highlightedSpans, type OutputSpan } from "../../ui/outputSpans.ts";

/** apps/mobile's `mt-1.5` between a call and what it gave back. */
const OUTPUT_GAP = 6;

export interface WorkRowSpanColors {
  readonly foreground: string;
  readonly muted: string;
  readonly danger: string;
}

export interface WorkRowHighlighter {
  readonly command: (code: string, language: "shellscript" | "powershell") => HighlightedLines;
  readonly code: (code: string, language: string) => HighlightedLines;
}

function plain(text: string, color: string): OutputSpan[] {
  return [{ text, style: { color } }];
}

export function commandTextSpans(
  command: string,
  color: string,
  highlight: WorkRowHighlighter,
): OutputSpan[] {
  const code = withVisibleControlCharacters(command.trim());
  return highlightedSpans(highlight.command(code, commandHighlightLanguage(code)), color);
}

/** What an open work row shows as text: the call or its full detail, its output, its exit code. */
export function workRowSpans(input: {
  readonly item: OrchestrationV2TurnItem;
  readonly call: ReturnType<typeof toolCallLines> | null;
  readonly fullDetail: string | null;
  readonly output: string | null;
  readonly exitCode: number | null;
  readonly colors: WorkRowSpanColors;
  readonly highlight: WorkRowHighlighter;
}): ReadonlyArray<OutputSpan> {
  const { item, call, fullDetail, output, exitCode, colors, highlight } = input;
  const text = (value: string, color: string) =>
    isJsonToolText(value)
      ? highlightedSpans(highlight.code(value, "json"), colors.foreground)
      : plain(value, color);

  const paragraphs: OutputSpan[][] = [];
  if (call !== null) {
    if (call.command) {
      paragraphs.push(commandTextSpans(call.command, colors.foreground, highlight));
    }
    for (const argument of call.args ?? []) {
      const language = toolArgumentLanguage(
        argument,
        item.type === "dynamic_tool" ? item : undefined,
      );
      const value = language
        ? highlightedSpans(highlight.code(argument.text, language), colors.foreground)
        : plain(argument.text, colors.foreground);
      paragraphs.push(
        language && !argument.inlineJson
          ? [...plain(`${argument.key}\n`, colors.muted), ...value]
          : [...plain(`${argument.key} `, colors.foreground), ...value],
      );
    }
    if (call.argsText) paragraphs.push(text(call.argsText, colors.foreground));
  } else if (fullDetail) {
    paragraphs.push(text(fullDetail, colors.muted));
  }
  for (const part of [
    output ? text(output, colors.muted) : null,
    exitCode === null ? null : plain(`exit ${exitCode}`, colors.danger),
  ]) {
    if (part === null) continue;
    const [first, ...rest] = part;
    paragraphs.push(
      paragraphs.length === 0 || first === undefined
        ? part
        : [{ ...first, gap: OUTPUT_GAP }, ...rest],
    );
  }
  return paragraphs.flatMap((paragraph, index) =>
    index === 0 ? paragraph : [{ text: "\n" }, ...paragraph],
  );
}
