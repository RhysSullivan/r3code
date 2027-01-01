import { resolveCodeFenceRenderer } from "@t3tools/client-runtime/markdown-code-fences";

import { resolveHighlightLanguage } from "../lib/highlightLanguage";

export function codeFenceRenderer(fence: string, mathRenderingEnabled: boolean) {
  return resolveCodeFenceRenderer(fence, mathRenderingEnabled, (language) =>
    resolveHighlightLanguage({ language }),
  );
}
