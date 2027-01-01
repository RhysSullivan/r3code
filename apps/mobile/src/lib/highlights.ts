import { createCodeHighlighter } from "@t3tools/client-runtime/work-log/code-highlighter";
import type { T3Highlights } from "@t3tools/mobile-highlights-native";
import { NitroModules } from "react-native-nitro-modules";

import { highlightLanguageId } from "./highlightLanguage";
import { HIGHLIGHTS_THEME_STYLES } from "./highlights.generated";

// @pierre/highlights compiled to native code (modules/t3-highlights). Missing
// from binaries built before it shipped, where code renders as plain text.
const nativeHighlights = NitroModules.hasHybridObject("T3Highlights")
  ? NitroModules.createHybridObject<T3Highlights>("T3Highlights")
  : undefined;

export const { tokenizeCode, highlightCommand, highlightCode } = createCodeHighlighter({
  tokenize: (code, language) => nativeHighlights?.tokenize(code, language),
  languageId: highlightLanguageId,
  styles: HIGHLIGHTS_THEME_STYLES,
});
