import {
  codeFenceDisplayName,
  fencedCodeMarkdown,
} from "@t3tools/client-runtime/markdown-code-fences";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, View } from "nitro-ui-renderer";
import { useMemo, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { highlightCode } from "../../lib/highlights.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { OutputText } from "../../ui/OutputText.tsx";
import { highlightedSpans } from "../../ui/outputSpans.ts";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";
import { CodeBlockFrame, CodeBlockHeaderButton, useCodeBlockStyle } from "./CodeBlockFrame.tsx";
import type { MarkdownStyleVariant } from "./markdownStyle.ts";

const PADDING = 12;

/** apps/mobile's HighlightedCodeBlock: a fence in a language the renderer cannot color. */
export function HighlightedCodeBlock(props: {
  readonly code: string;
  readonly fence: string;
  readonly language: string;
  readonly variant?: MarkdownStyleVariant | undefined;
}) {
  const { code, fence, language } = props;
  const m = useMessages();
  const { appearance } = useTheme();
  const { colors, fontSize, lineHeight } = useCodeBlockStyle(props.variant);
  // Kept with its code: a list cell takes over another message's block.
  const [wrappedCode, setWrappedCode] = useState<string | null>(null);
  const wrapped = wrappedCode === code;
  const spans = useMemo(
    () => highlightedSpans(highlightCode(code, language, appearance), colors.code),
    [code, language, appearance, colors.code],
  );
  // A row scroller takes no height from its content; every line is on one row in it.
  const height = code.split("\n").length * lineHeight + 2 * PADDING;
  // Not selectable: as in the renderer's own block, a long press opens the copy menu instead.
  const text = (
    <ContextMenu
      items={[
        {
          id: "copy-code",
          title: m(msg({ context: "verb, copies the code" })`Copy`),
          systemImage: "doc.on.doc",
        },
        { id: "copy-markdown", title: m(msg("Copy as Markdown")), systemImage: "doc.text" },
      ]}
      onSelect={(id) => copyText(id === "copy-markdown" ? fencedCodeMarkdown(code, fence) : code)}
    >
      <View layout={{ padding: PADDING }}>
        <OutputText
          spans={spans}
          maxHeight={Number.MAX_SAFE_INTEGER}
          fontSize={fontSize}
          lineHeight={lineHeight}
          wraps={wrapped}
          selectable={false}
        />
      </View>
    </ContextMenu>
  );
  return (
    <CodeBlockFrame
      label={codeFenceDisplayName(fence)}
      code={code}
      variant={props.variant}
      actions={
        <CodeBlockHeaderButton
          icon="text.alignleft"
          label={wrapped ? m(msg("Disable line wrap")) : m(msg("Wrap lines"))}
          color={wrapped ? colors.code : colors.muted}
          onPress={() => setWrappedCode(wrapped ? null : code)}
        />
      }
    >
      {wrapped ? (
        text
      ) : (
        <ScrollView layout={{ flex: undefined, flexDirection: "row", height }}>
          <ScrollViewContent layout={{ flexDirection: "row" }}>{text}</ScrollViewContent>
        </ScrollView>
      )}
    </CodeBlockFrame>
  );
}
