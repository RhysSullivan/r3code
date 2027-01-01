import { createCodeHighlighter } from "@t3tools/client-runtime/work-log/code-highlighter";
import { T3Highlights } from "app-t3highlights";

import { highlightLanguageId } from "./highlightLanguage.ts";
import { HIGHLIGHTS_THEME_STYLES } from "./highlights.generated.ts";

// @pierre/highlights compiled to native code (Modules/T3Highlights) on iOS and Android.
let nativeHighlights: T3Highlights | null | undefined;
function highlighter(): T3Highlights | null {
  if (nativeHighlights === undefined) {
    try {
      nativeHighlights = new T3Highlights();
    } catch {
      nativeHighlights = null;
    }
  }
  return nativeHighlights;
}

export const { tokenizeCode, highlightCommand, highlightCode } = createCodeHighlighter({
  tokenize: (code, language) => highlighter()?.tokenize(code, language),
  languageId: highlightLanguageId,
  styles: HIGHLIGHTS_THEME_STYLES,
});
