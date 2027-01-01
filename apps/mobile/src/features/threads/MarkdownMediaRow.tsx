import type { MarkdownMedia } from "@t3tools/shared/markdownMediaRows";
import { useContext } from "react";
import { View } from "react-native";

import type { MarkdownImageRenderer } from "../../native/SelectableMarkdownText";
import { MarkdownMediaCaption, MarkdownMediaCaptionedContext } from "./MarkdownMediaCaption";
import { MarkdownImageAvailableWidthContext } from "./ThreadMarkdownImage";

const GAP = 8;

/** Pictures written on one line, such as a before and an after, side by side with their names. */
export function MarkdownMediaRow(props: {
  readonly media: ReadonlyArray<MarkdownMedia>;
  readonly renderImage: MarkdownImageRenderer;
}) {
  const available = useContext(MarkdownImageAvailableWidthContext);
  const count = Math.min(props.media.length, 3);
  const width = Math.floor((available - GAP * (count - 1)) / count);
  return (
    <MarkdownImageAvailableWidthContext value={width}>
      <View className="flex-row flex-wrap" style={{ gap: GAP }}>
        {props.media.map(({ alt, href, offset }) => {
          const name = alt.trim() || null;
          return (
            <View key={offset} className="gap-1.5" style={{ width }}>
              <MarkdownMediaCaptionedContext value={name !== null}>
                {props.renderImage({ href, alt: name, title: null })}
              </MarkdownMediaCaptionedContext>
              <MarkdownMediaCaption name={name} />
            </View>
          );
        })}
      </View>
    </MarkdownImageAvailableWidthContext>
  );
}
