import { createContext, type ReactNode, use } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useTheme } from "../../ui/theme.ts";
import type { MarkdownImage } from "../markdown/markdownDocument.ts";
import { useTimelineEmbedWidth } from "./embedWidth.ts";

const GAP = 8;
const ROW_LAYOUT = { flexDirection: "row", flexWrap: "wrap", gap: GAP } as const;

interface MessageMediaFrame {
  /** What a row or a fold leaves of the timeline's width. */
  readonly width: number;
  /** The row already puts the name under the picture or clip, which then leaves it out. */
  readonly captioned: boolean;
}

const MessageMediaFrameContext = createContext<MessageMediaFrame | null>(null);

/** The width a picture or clip of a message may take, and whether something else names it. */
export function useMessageMediaFrame(): MessageMediaFrame {
  const frame = use(MessageMediaFrameContext);
  const width = useTimelineEmbedWidth();
  return frame ?? { width, captioned: false };
}

/** Takes `inset` off the width that media inside may have. */
export function MessageMediaInset(props: { readonly inset: number; readonly children: ReactNode }) {
  const { width } = useMessageMediaFrame();
  return (
    <MessageMediaFrameContext value={{ width: width - props.inset, captioned: false }}>
      {props.children}
    </MessageMediaFrameContext>
  );
}

/** Pictures written on one line, such as a before and an after, side by side with their names. */
export function MarkdownMediaRow(props: {
  readonly images: ReadonlyArray<MarkdownImage>;
  readonly renderImage: (image: MarkdownImage, index: number) => ReactNode;
}) {
  const theme = useTheme();
  const available = useMessageMediaFrame().width;
  const count = Math.min(props.images.length, 3);
  const width = Math.floor((available - GAP * (count - 1)) / count);
  return (
    <View layout={ROW_LAYOUT}>
      {props.images.map((image, index) => {
        const name = image.alt.trim();
        return (
          // oxlint-disable-next-line react/no-array-index-key -- the same picture may stand in a row twice
          <View key={`${index}:${image.url}`} layout={{ width, gap: 6 }}>
            <MessageMediaFrameContext value={{ width, captioned: name !== "" }}>
              {props.renderImage(image, index)}
            </MessageMediaFrameContext>
            {name === "" ? null : (
              <Text fontSize={12} lineHeight={16} color={theme.muted} numberOfLines={0}>
                {name}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}
