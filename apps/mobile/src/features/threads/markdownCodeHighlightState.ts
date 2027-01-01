import { useMemo } from "react";

import { resolveHighlightLanguage } from "../../lib/highlightLanguage";
import type {
  HighlightedLines,
  HighlightScheme,
} from "@t3tools/client-runtime/work-log/code-highlighter";
import { highlightCode } from "../../lib/highlights";

export function useMarkdownCodeHighlight(input: {
  readonly code: string;
  readonly enabled: boolean;
  readonly language: string | null | undefined;
  readonly theme: HighlightScheme;
}): HighlightedLines | null {
  const { code, enabled, theme } = input;
  const language = input.language?.trim();
  return useMemo(
    () =>
      enabled && language
        ? highlightCode(code, resolveHighlightLanguage({ language }), theme)
        : null,
    [code, enabled, language, theme],
  );
}
