import { loadMermaidDiagram, type MermaidDiagram } from "@t3tools/client-runtime/mermaid-diagram";
import { mermaidSvgForNative, withDiagramBackground } from "@t3tools/client-runtime/mermaid-svg";
import * as Hash from "effect/Hash";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { Image, Text, View } from "nitro-ui-renderer";
import type { ImageLoader, View as NativeView } from "nitro-ui-renderer/hybrids";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { svgImageLoaderFor } from "../../ui/RemoteImage.tsx";
import { presentImageViewer, rasterizeSvg } from "../../ui/uikit.ts";
import {
  type CodeBlockColors,
  CodeBlockFrame,
  CodeBlockHeaderButton,
  useCodeBlockStyle,
} from "./CodeBlockFrame.tsx";
import type { MarkdownStyleVariant } from "./markdownStyle.ts";

// Pele measures labels with metrics close to Helvetica when no canvas is available.
const DIAGRAM_FONT = Platform.OS === "ios" ? "Helvetica" : "sans-serif";
/** The widest a chat gets, at three pixels to a point. */
const DRAWN_WIDTH = 700 * 3;
// The image viewer zooms a bitmap: about twice a phone's screen leaves room to zoom while bounding
// the memory one image takes.
const EXPORT_LONGEST_SIDE = 3072;
const DIAGRAM_FILES = "t3-diagrams";

const settled = new Map<string, MermaidDiagram>();

/** The drawn diagram, or null while its source still draws; at once when it was drawn before. */
function useDiagram(source: string): MermaidDiagram | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      let live = true;
      if (!settled.has(source)) {
        void loadMermaidDiagram(source).then((diagram) => {
          if (settled.size >= 64) settled.delete(settled.keys().next().value!);
          settled.set(source, diagram);
          if (live) onChange();
        });
      }
      return () => {
        live = false;
        // A renderer that failed to load is asked for again when the message comes back.
        const diagram = settled.get(source);
        if (diagram?.status === "error" && diagram.reason === "load") settled.delete(source);
      };
    },
    [source],
  );
  return useSyncExternalStore(subscribe, () => settled.get(source) ?? null);
}

function diagramSvg(svg: string, colors: CodeBlockColors, monoFamily: string) {
  const { text, mix } = colors;
  return mermaidSvgForNative(svg, {
    "--pele-bg": colors.background,
    "--pele-fg": text,
    "--pele-muted": mix(text, 0.65),
    "--pele-line": mix(text, 0.55),
    "--pele-surface": mix(text, 0.06),
    "--pele-surface-alt": mix(text, 0.12),
    "--pele-border": mix(text, 0.28),
    "--pele-accent": colors.link,
    "--pele-font": DIAGRAM_FONT,
    "--pele-font-mono": monoFamily,
  });
}

/** Opens the diagram full screen, drawn large enough to zoom. Named by content, like its picture. */
async function openDiagram(
  svg: string,
  background: string,
  title: string,
  source: NativeView | null,
) {
  const xml = withDiagramBackground(svg, background);
  const name = `${DIAGRAM_FILES}/${(Hash.string(xml) >>> 0).toString(36)}`;
  const platform = t3Platform();
  const png = await rasterizeSvg(xml, EXPORT_LONGEST_SIDE);
  await platform.writeCacheFileBytes(`${name}.png`, png);
  const url = await platform.copyCacheFile(`${name}.png`, `${name}/${title}.png`);
  presentImageViewer([{ url, title, ...(source === null ? {} : { source }) }], 0, () => {
    void platform.removeCacheFiles(name);
    void platform.removeCacheFiles(`${name}.png`);
  });
}

function DiagramPicture(props: {
  readonly loader: ImageLoader;
  readonly width: number;
  readonly height: number;
  readonly onOpen: (source: NativeView | null) => void;
}) {
  const m = useMessages();
  const picture = useRef<NativeView | null>(null);
  return (
    // In a row the width resolves first, so the height follows the shrunk width.
    <View layout={{ flexDirection: "row", justifyContent: "center" }}>
      <Pressable
        accessibilityTitle={m(msg`${{ name: "Mermaid" }} diagram`)}
        onPress={() => props.onOpen(picture.current)}
        layout={{
          width: props.width,
          flexShrink: 1,
          aspectRatio: props.width / props.height,
        }}
      >
        <Image
          ref={(view: NativeView | null) => {
            picture.current = view;
          }}
          image={props.loader}
          resizeMode="contain"
          layout={{ width: "100%", height: "100%" }}
        />
      </Pressable>
    </View>
  );
}

/** apps/mobile's MermaidCodeBlock: a complete ```mermaid fence, with a toggle back to its source. */
export function MermaidBlock(props: {
  readonly code: string;
  readonly variant?: MarkdownStyleVariant | undefined;
}) {
  const m = useMessages();
  const typography = useAppearanceTypography();
  const source = props.code.trim();
  const diagram = useDiagram(source);
  // Kept with its source: a list cell takes over another message's block.
  const [codeOf, setCodeOf] = useState<string | null>(null);
  const showCode = codeOf === source;
  const { colors, fontSize, lineHeight } = useCodeBlockStyle(props.variant);
  const svg =
    diagram?.status === "ready" ? diagramSvg(diagram.svg, colors, typography.nativeMonoFont) : null;
  const title = m(msg`${{ name: "Mermaid" }} diagram`);
  return (
    <CodeBlockFrame
      label="Mermaid"
      code={props.code}
      variant={props.variant}
      actions={
        svg === null ? null : (
          <CodeBlockHeaderButton
            icon={showCode ? "flowchart" : "chevron.left.forwardslash.chevron.right"}
            label={showCode ? m(msg("Show diagram")) : m(msg("Show code"))}
            color={colors.muted}
            onPress={() => setCodeOf(showCode ? null : source)}
          />
        )
      }
    >
      <View layout={{ padding: 12 }}>
        {diagram?.status === "error" ? (
          <Text
            fontSize={fontSize * 0.85}
            color={colors.muted}
            numberOfLines={0}
            layout={{ marginBottom: 8 }}
          >
            {m(
              msg`Unable to render diagram: ${{
                error:
                  diagram.reason === "load"
                    ? m(msg("The diagram renderer failed to load."))
                    : (diagram.message ?? m(msg("The diagram could not be rendered."))),
              }}`,
            )}
          </Text>
        ) : null}
        {svg !== null && diagram?.status === "ready" && !showCode ? (
          <DiagramPicture
            loader={svgImageLoaderFor(
              `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
              Math.ceil(
                Math.max(diagram.width, diagram.height) *
                  Math.min(3, DRAWN_WIDTH / diagram.width, EXPORT_LONGEST_SIDE / diagram.height),
              ),
            )}
            width={diagram.width}
            height={diagram.height}
            onOpen={(view) => {
              void openDiagram(svg, colors.background, title, view).catch(() => undefined);
            }}
          />
        ) : (
          <Text
            fontSize={fontSize}
            lineHeight={lineHeight}
            color={colors.code}
            font={typography.monoFont}
            numberOfLines={0}
          >
            {props.code}
          </Text>
        )}
      </View>
    </CodeBlockFrame>
  );
}
