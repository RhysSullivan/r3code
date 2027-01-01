import { writeCopiedSelectionComposerContext } from "@t3tools/client-runtime/composer-context-paste";
import type { ComposerContextClipboardFragment } from "@t3tools/contracts/composerContextClipboard";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import { useAtomValue } from "@effect/atom-react";
import { mayContainMath } from "@t3tools/shared/markdownDisplayMath";
import { msg } from "gt-i18n";
import { T3MarkdownView } from "app-t3markdown";
import {
  memo,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform } from "nitro-ui-core";
import { registerView, type SharedViewProps, View, viewPropsSetters } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { appearanceTypographyAtom, useAppearanceTypography } from "../../ui/fonts.ts";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { hasNative } from "../../lib/nativeParts.ts";
import { attachContextToCopy } from "../../ui/uikit.ts";
import { highlightCode } from "../../lib/highlights.ts";
import { useReadAloudText } from "../read-aloud/readAloudText.ts";
import {
  androidMathJson,
  joinLinksJson,
  type MarkdownImage,
  markdownLinksJson,
  markdownCitationRange,
  markdownParts,
  markdownPartsWithTemplates,
  markdownWithoutFileLinks,
  markdownWithWholeMath,
  nestedCodeBlocks,
  preparedMarkdown,
} from "./markdownDocument.ts";
import { HighlightedCodeBlock } from "./HighlightedCodeBlock.tsx";
import { MermaidBlock } from "./MermaidBlock.tsx";
import { fileLinkColor, markdownStyleJson, type MarkdownStyleVariant } from "./markdownStyle.ts";

interface NativeMarkdownProps extends SharedViewProps {
  markdown?: string;
  styleJson?: string;
  linksJson?: string;
  linkMenusJson?: string;
  hugsContent?: boolean;
  preserveSoftBreaks?: boolean;
  literalMath?: boolean;
  mathJson?: string;
  mathScrollKey?: string;
  blockSlotsJson?: string;
  nestedCodeJson?: string;
  streaming?: boolean;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    T3MarkdownView: { view: T3MarkdownView; props: NativeMarkdownProps };
  }
}

const NativeMarkdown = registerView("T3MarkdownView", () => new T3MarkdownView(), {
  ...viewPropsSetters,
  styleJson: (view, styleJson) => {
    view.styleJson = styleJson ?? "";
  },
  linksJson: (view, linksJson) => {
    view.linksJson = linksJson ?? "";
  },
  linkMenusJson: (view, linkMenusJson) => {
    view.linkMenusJson = linkMenusJson ?? "";
  },
  hugsContent: (view, hugsContent) => {
    view.hugsContent = hugsContent ?? false;
  },
  mathScrollKey: (view, key) => {
    view.mathScrollKey = key ?? "";
  },
  mathJson: (view, mathJson) => {
    view.mathJson = mathJson ?? "";
  },
  literalMath: (view, literalMath) => {
    view.literalMath = literalMath ?? false;
  },
  preserveSoftBreaks: (view, preserveSoftBreaks) => {
    view.preserveSoftBreaks = preserveSoftBreaks ?? false;
  },
  blockSlotsJson: (view, blockSlotsJson) => {
    view.blockSlotsJson = blockSlotsJson ?? "";
  },
  nestedCodeJson: (view, nestedCodeJson) => {
    if (hasNative(view, "nestedCodeJson")) view.nestedCodeJson = nestedCodeJson ?? "";
  },
  markdown: (view, markdown) => {
    view.markdown = markdown ?? "";
  },
  streaming: (view, streaming) => {
    view.streaming = streaming ?? false;
  },
});

/**
 * Whether formulas stay as written: in a user's bubble, and in replies while "Render math" is off.
 * Text without any keeps the default, so that a prewarmed layout still fits it.
 */
function staysLiteral(source: string, variant: MarkdownStyleVariant | undefined, math: boolean) {
  return variant === "userBubble" || (!math && mayContainMath(source));
}

// Only the iOS renderer parses with md4c; Android's links bare URLs itself.
function preparedForRenderer(
  source: string,
  theme: Theme,
  variant: MarkdownStyleVariant | undefined,
  windowsDrivePaths: boolean | undefined,
  literalMath: boolean,
) {
  const text = Platform.OS === "ios" && !literalMath ? markdownWithWholeMath(source) : source;
  const preparedText =
    variant === "forge"
      ? markdownWithoutFileLinks(text, Platform.OS === "ios")
      : preparedMarkdown(text, Platform.OS === "ios", windowsDrivePaths);
  return {
    preparedText,
    fileLinks: variant === "forge" ? "" : markdownLinksJson(preparedText, fileLinkColor(theme)),
    mathJson: Platform.OS === "android" && !literalMath ? androidMathJson(preparedText) : "",
  };
}

/** A copied chip keeps its URL, which names its record. */
const withCopiedLinks = (styleJson: string) =>
  styleJson.replace("{", '{"copyLinksAsMarkdown":true,');

/** Colors for the code in lists and quotes that the native view has none for. */
function nestedCodeColorsJson(markdown: string, appearance: Theme["appearance"]): string {
  const blocks = nestedCodeBlocks(markdown).flatMap(({ code, language }) => {
    const tokens = [];
    let end = 0;
    for (const line of highlightCode(code, language, appearance)) {
      for (const { content, color } of line) {
        const start = end;
        end += content.length;
        if (color) tokens.push({ start, end, color });
      }
      // The line break.
      end += 1;
    }
    return tokens.length > 0 ? [{ code, tokens }] : [];
  });
  return blocks.length > 0 ? JSON.stringify(blocks) : "";
}

let prewarmHost: T3MarkdownView | null = null;

/** Pre-parses and pre-lays out non-streaming markdown off the scroll critical path. */
export function prewarmMarkdown(
  text: string,
  theme: Theme,
  m: MessageResolver,
  options?: {
    readonly variant?: MarkdownStyleVariant;
    readonly splitImages?: boolean;
    readonly width?: number;
    readonly windowsDrivePaths?: boolean;
  },
): void {
  if (text.trim().length === 0) return;
  const host = (prewarmHost ??= new T3MarkdownView());
  const typography = appAtomRegistry.get(appearanceTypographyAtom);
  const { variant, windowsDrivePaths, width = 0, splitImages } = options ?? {};
  const styleJson = markdownStyleJson(theme, m, typography, variant, windowsDrivePaths);
  const math = appAtomRegistry.get(preferencesAtom).mathRenderingEnabled;
  const prewarm = (source: string) => {
    // The native prewarm lays formulas out, which would never be used.
    const literalMath = staysLiteral(source, variant, math);
    if (literalMath && variant !== "userBubble") return;
    const { preparedText, fileLinks, mathJson } = preparedForRenderer(
      source,
      theme,
      variant,
      windowsDrivePaths,
      literalMath,
    );
    host.prewarm(preparedText, styleJson, fileLinks, width, mathJson);
  };
  if (splitImages) {
    for (const part of markdownPartsWithTemplates(text)) {
      if (part.kind !== "markdown" || part.text.trim().length === 0) continue;
      prewarm(part.text);
    }
    return;
  }
  prewarm(text);
}

export type { MarkdownImage };

export interface MarkdownProps {
  readonly text: string;
  readonly mathScrollKey?: string | undefined;
  readonly streaming?: boolean;
  /** A link tapped, or opened from the default menu; without it, web links open in Safari. */
  readonly onLinkPress?: (url: string) => void;
  /**
   * Long-press menus of the links that have their own, as the native view's `linkMenusJson`. Any
   * other link gets Open, Copy and (on iOS) Share.
   */
  readonly linkMenusJson?: string;
  readonly onCite?: ((text: string, start: number, end: number) => void) | undefined;
  /** An item of a link's own menu chosen, by its id. */
  readonly onLinkMenuAction?: (url: string, id: string) => void;
  /** More `linksJson` entries for this document (thread and mention chips), ahead of its file links. */
  readonly linksJson?: string;
  /** The records its chips name, which copying a part of the text takes along. */
  readonly copiedContext?: ComposerContextClipboardFragment | undefined;
  /** Where the text is drawn, when not on the thread's canvas. */
  readonly variant?: MarkdownStyleVariant;
  /** The host's `windowsDrivePaths` capability; `false` leaves inline `C:\x` as code. */
  readonly windowsDrivePaths?: boolean;
  /** An image drawn inside the native renderer tapped; falls back to `onLinkPress`. */
  readonly onImagePress?: (url: string) => void;
  /** Called when a GFM task-list checkbox is toggled. */
  readonly onTaskListItemPress?: (index: number, checked: boolean, text: string) => void;
  /** Active native block slots (`{ [slotId]: heightPt }`) and layout callback. */
  readonly blockSlotsJson?: string;
  readonly onBlockSlotsLayout?: (layoutJson: string) => void;
  /** Draws images alone on a line, as apps/mobile's image renderer does; else the renderer does. */
  readonly renderImage?: (image: MarkdownImage, index: number) => ReactNode;
  /** Draws the images that stand on one line, side by side; without it each has a line of its own. */
  readonly renderImageRow?: ((images: ReadonlyArray<MarkdownImage>) => ReactNode) | undefined;
  /** Draws the templates Codex saved, with `renderImage`; without it a directive shows as written. */
  readonly renderTemplate?: ((template: CodexArtifactTemplate) => ReactNode) | undefined;
}

const PARTS_LAYOUT = { gap: 8, alignItems: "stretch" } as const;
const IMAGE_PART_LAYOUT = { alignItems: "flex-start" } as const;
// apps/mobile's cards keep 8 pt of their own on each side; the gap between parts is one of them.
const TEMPLATE_MARGIN = 8;
// apps/mobile leaves 12 pt between such a row and its text.
const ROW_MARGIN = 4;

/** The images of `parts` from `index` on that share its line. */
function imageRow(parts: ReturnType<typeof markdownParts>, index: number) {
  const images: MarkdownImage[] = [];
  for (const { line } = parts[index]!; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.kind !== "image" || part.line !== line) break;
    images.push(part.image);
  }
  return images;
}

/** Markdown drawn by the enriched-markdown renderer, the one the React Native app uses. */
/**
 * What the text parts of one split message share for Cite. One object for the
 * life of the message, read when the user cites, so a new delta or a new `onCite`
 * rebinds no native listener.
 */
interface CitationGroup {
  readonly views: Map<number, T3MarkdownView>;
  parts: ReturnType<typeof markdownParts>;
  cite: MarkdownProps["onCite"];
}

export const Markdown = memo(function Markdown(props: MarkdownProps) {
  const [group] = useState<CitationGroup>(() => ({ views: new Map(), parts: [], cite: undefined }));
  const parts = !props.renderImage
    ? null
    : props.renderTemplate
      ? markdownPartsWithTemplates(props.text)
      : markdownParts(props.text);
  const cite = props.onCite;
  // A render that never commits must not change what the committed text views cite.
  /* oxlint-disable react/immutability -- `group` is one mutable record per mounted Markdown; only event callbacks read it, never render. */
  useLayoutEffect(() => {
    group.parts = parts ?? [];
    group.cite = cite;
  }, [group, parts, cite]);
  /* oxlint-enable react/immutability */
  if (parts === null || (parts.length === 1 && parts[0]!.kind !== "template")) {
    const only = parts?.[0];
    return only?.kind === "image" ? (
      props.renderImage!(only.image, 0)
    ) : only?.kind === "diagram" ? (
      <MermaidBlock code={only.code} variant={props.variant} />
    ) : only?.kind === "code" ? (
      <HighlightedCodeBlock
        code={only.code}
        fence={only.fence}
        language={only.language}
        variant={props.variant}
      />
    ) : (
      <MarkdownText
        text={props.text}
        mathScrollKey={props.mathScrollKey}
        streaming={props.streaming}
        onLinkPress={props.onLinkPress}
        linkMenusJson={props.linkMenusJson}
        onCite={props.onCite}
        onLinkMenuAction={props.onLinkMenuAction}
        linksJson={props.linksJson}
        copiedContext={props.copiedContext}
        variant={props.variant}
        windowsDrivePaths={props.windowsDrivePaths}
        onImagePress={props.onImagePress}
        onTaskListItemPress={props.onTaskListItemPress}
        blockSlotsJson={props.blockSlotsJson}
        onBlockSlotsLayout={props.onBlockSlotsLayout}
      />
    );
  }
  const citationGroup = props.onCite ? group : undefined;
  let imageIndex = 0;
  return (
    <View layout={PARTS_LAYOUT}>
      {parts.map((part, index) =>
        part.kind === "diagram" ? (
          <MermaidBlock key={`diagram:${part.line}`} code={part.code} variant={props.variant} />
        ) : part.kind === "code" ? (
          <HighlightedCodeBlock
            key={`code:${part.line}`}
            code={part.code}
            fence={part.fence}
            language={part.language}
            variant={props.variant}
          />
        ) : part.kind === "image" && part.row === true && props.renderImageRow ? (
          part.slot === undefined && (
            <View
              key={`row:${part.line}`}
              layout={{
                marginTop: index === 0 ? 0 : ROW_MARGIN,
                marginBottom:
                  index + imageRow(parts, index).length === parts.length ? 0 : ROW_MARGIN,
              }}
            >
              {props.renderImageRow(imageRow(parts, index))}
            </View>
          )
        ) : part.kind === "image" ? (
          <View key={`img:${part.line}:${part.slot ?? 0}`} layout={IMAGE_PART_LAYOUT}>
            {/* oxlint-disable-next-line react/immutability -- map runs during render, so the count never changes after it */}
            {props.renderImage!(part.image, imageIndex++)}
          </View>
        ) : part.kind === "template" ? (
          <View
            key={`template:${part.line}`}
            layout={{
              marginTop: index === 0 || parts[index - 1]!.kind === "template" ? TEMPLATE_MARGIN : 0,
              marginBottom: index === parts.length - 1 ? TEMPLATE_MARGIN : 0,
            }}
          >
            {props.renderTemplate!(part.template)}
          </View>
        ) : (
          <MarkdownText
            key={`md:${part.line}`}
            text={part.text}
            mathScrollKey={props.mathScrollKey}
            streaming={props.streaming === true && index === parts.length - 1}
            onLinkPress={props.onLinkPress}
            linkMenusJson={props.linkMenusJson}
            citationGroup={citationGroup}
            partIndex={index}
            onLinkMenuAction={props.onLinkMenuAction}
            linksJson={props.linksJson}
            copiedContext={props.copiedContext}
            variant={props.variant}
            windowsDrivePaths={props.windowsDrivePaths}
            onImagePress={props.onImagePress}
            onTaskListItemPress={props.onTaskListItemPress}
            blockSlotsJson={props.blockSlotsJson}
            onBlockSlotsLayout={props.onBlockSlotsLayout}
          />
        ),
      )}
    </View>
  );
});

const MarkdownText = memo(function MarkdownText(props: {
  readonly text: string;
  readonly mathScrollKey?: string | undefined;
  readonly streaming?: boolean | undefined;
  readonly onLinkPress?: ((url: string) => void) | undefined;
  readonly linkMenusJson?: string | undefined;
  /** Set on the text parts of a split message, which cite across their siblings. */
  readonly citationGroup?: CitationGroup | undefined;
  readonly partIndex?: number | undefined;
  readonly onCite?: MarkdownProps["onCite"];
  readonly onLinkMenuAction?: ((url: string, id: string) => void) | undefined;
  readonly linksJson?: string | undefined;
  readonly copiedContext?: MarkdownProps["copiedContext"];
  readonly variant?: MarkdownStyleVariant | undefined;
  readonly windowsDrivePaths?: boolean | undefined;
  readonly onImagePress?: ((url: string) => void) | undefined;
  readonly onTaskListItemPress?:
    | ((index: number, checked: boolean, text: string) => void)
    | undefined;
  readonly blockSlotsJson?: string | undefined;
  readonly onBlockSlotsLayout?: ((layoutJson: string) => void) | undefined;
}) {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const m = useMessages();
  const styleJson = markdownStyleJson(theme, m, typography, props.variant, props.windowsDrivePaths);
  const math = useAtomValue(preferencesAtom, (preferences) => preferences.mathRenderingEnabled);
  const literalMath = staysLiteral(props.text, props.variant, math);
  const { preparedText, fileLinks, mathJson } = preparedForRenderer(
    props.text,
    theme,
    props.variant,
    props.windowsDrivePaths,
    literalMath,
  );
  const linksJson = joinLinksJson(props.linksJson ?? "", fileLinks);
  const {
    citationGroup,
    partIndex = 0,
    onCite,
    onLinkPress,
    onLinkMenuAction,
    onImagePress,
    onTaskListItemPress,
    onBlockSlotsLayout,
    copiedContext,
  } = props;
  const imagePress = onImagePress ?? onLinkPress;
  const streaming = props.streaming ?? false;
  const nativeView = useRef<T3MarkdownView | null>(null);
  const bind = useCallback(
    (view: T3MarkdownView | null) => {
      if (view === null) return;
      nativeView.current = view;
      citationGroup?.views.set(partIndex, view);
      const cite = citationGroup
        ? (text: string, start: number, end: number) => {
            const range = markdownCitationRange(
              citationGroup.parts,
              partIndex,
              (i) => (i === partIndex ? text : (citationGroup.views.get(i)?.citationText() ?? "")),
              start,
              end,
            );
            citationGroup.cite?.(range.text, range.start, range.end);
          }
        : onCite;
      if (cite) view.setOnCite(m(msg({ context: "verb, quote selected text" })`Cite`), cite);
      if (onLinkPress !== undefined) {
        view.setOnLinkPress(onLinkPress);
      }
      if (onLinkMenuAction !== undefined) {
        view.setOnLinkMenuAction(onLinkMenuAction);
      }
      if (imagePress !== undefined) {
        view.setOnImagePress(imagePress);
      }
      if (onTaskListItemPress !== undefined) {
        view.setOnTaskListItemPress(onTaskListItemPress);
      }
      if (onBlockSlotsLayout !== undefined) {
        view.setOnBlockSlotsLayout(onBlockSlotsLayout);
      }
      if (copiedContext !== undefined && hasNative(view, "setOnSelectionCopy")) {
        view.setOnSelectionCopy((text, format) => {
          writeCopiedSelectionComposerContext({ text, format }, copiedContext, attachContextToCopy);
        });
      }
      return () => {
        nativeView.current = null;
        citationGroup?.views.delete(partIndex);
        if (cite) view.setOnCite("", undefined);
        view.setOnLinkPress(undefined);
        view.setOnLinkMenuAction(undefined);
        view.setOnImagePress(undefined);
        view.setOnTaskListItemPress(undefined);
        view.setOnBlockSlotsLayout(undefined);
        if (hasNative(view, "setOnSelectionCopy")) view.setOnSelectionCopy(undefined);
      };
    },
    [
      citationGroup,
      partIndex,
      m,
      onCite,
      onLinkPress,
      onLinkMenuAction,
      imagePress,
      onTaskListItemPress,
      onBlockSlotsLayout,
      copiedContext,
    ],
  );
  // Its colors come once it is whole: while a reply streams, each piece would color all of it again.
  const nestedCodeJson = useMemo(
    () => (streaming ? "" : nestedCodeColorsJson(preparedText, theme.appearance)),
    [streaming, preparedText, theme.appearance],
  );
  useReadAloudText(nativeView, `${linksJson}\n${preparedText}`, math);
  return (
    <NativeMarkdown
      styleJson={copiedContext ? withCopiedLinks(styleJson) : styleJson}
      linksJson={linksJson}
      linkMenusJson={props.linkMenusJson ?? ""}
      hugsContent={props.variant === "userBubble"}
      // apps/mobile's `preserveSoftBreaks`: a line break the user typed stays a line break.
      preserveSoftBreaks={props.variant === "userBubble"}
      mathJson={mathJson}
      mathScrollKey={mathJson && props.mathScrollKey ? `${props.mathScrollKey}:${partIndex}` : ""}
      literalMath={literalMath}
      blockSlotsJson={props.blockSlotsJson ?? ""}
      nestedCodeJson={nestedCodeJson}
      markdown={preparedText}
      streaming={streaming}
      ref={bind}
    />
  );
});
