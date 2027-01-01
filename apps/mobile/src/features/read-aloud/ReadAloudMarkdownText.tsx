import {
  readAloudHighlights,
  readAloudSelectionSource,
  readAloudTapSource,
} from "@t3tools/client-runtime/read-aloud-shown";
import { useRef, useState, useSyncExternalStore } from "react";
import { useGT } from "gt-react-native";
import { View, type ViewInstance } from "react-native";
import type { HighlightLayoutEvent, RenderedTextChangeEvent } from "react-native-enriched-markdown";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useMessagePassage } from "../threads/messagePassage";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";
import { alertReadAloudError, useReadAloudHighlight } from "./ReadAloudButton";
import { useReadAloudSettings } from "./useReadAloudSettings";
import { followReadAloud } from "./readAloudFollow";
import { readAloudController } from "./playback";

/**
 * A reply read aloud can read: tints what is read and keeps it in view; a tap reads from a word,
 * and a finished (`readable`) reply reads from a selection. `readAloud.markdown` is all the text
 * read, which can be more than this view shows.
 */
export function ReadAloudMarkdownText(
  props: SelectableMarkdownTextProps & {
    readonly readAloud: {
      readonly id: string;
      readonly markdown: string;
      readonly readable: boolean;
    };
  },
) {
  const { readAloud, ...markdownProps } = props;
  const settings = useReadAloudSettings();
  const highlight = useReadAloudHighlight(readAloud.id);
  const reading = useSyncExternalStore(readAloudController.subscribe, () =>
    readAloudController.isReading(readAloud.id),
  );
  const gt = useGT();
  const { themeAppearance, mathRenderingEnabled: math } = useAppearancePreferences();
  const [shown, setShown] = useState<RenderedTextChangeEvent | null>(null);
  const container = useRef<ViewInstance>(null);
  const passage = useMessagePassage(shown, container);
  const tints =
    highlight && shown
      ? readAloudHighlights(readAloud.markdown, shown, highlight, {
          math,
          appearance: themeAppearance === "dark" ? "dark" : "light",
        })
      : null;
  const onHighlightLayout = (event: HighlightLayoutEvent) => {
    if (!tints) {
      passage.onHighlightLayout(event);
      return;
    }
    const { highlights: rects } = event;
    const target = rects.at(-1);
    if (!target) return;
    container.current?.measureInWindow((_x, y) =>
      followReadAloud(readAloud.id, { top: y + target.y, height: target.height }),
    );
  };
  return (
    <View ref={container} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
      <SelectableMarkdownText
        {...markdownProps}
        highlights={tints ?? passage.highlights}
        // Only while the reply is read, so taps elsewhere keep their native behavior.
        onTextPress={
          reading && shown
            ? (tap) => {
                const place = readAloudTapSource(readAloud.markdown, shown, tap, { math });
                const moved = !place
                  ? null
                  : place.word
                    ? readAloudController.seek(readAloud.id, place.from)
                    : readAloudController.jump(readAloud.id, place.from);
                void moved?.then(() => alertReadAloudError(readAloud.id, gt`Could not read aloud`));
              }
            : undefined
        }
        onReadFromSelection={
          readAloud.readable && settings.provider !== "off" && shown
            ? (selection) => {
                const from = readAloudSelectionSource(readAloud.markdown, shown, selection, {
                  math,
                });
                void readAloudController
                  .start(
                    readAloud.id,
                    readAloud.markdown,
                    settings,
                    from ?? undefined,
                    from !== null,
                    undefined,
                    { windowsDrivePaths: markdownProps.windowsDrivePaths },
                  )
                  .then(() => alertReadAloudError(readAloud.id, gt`Could not read aloud`));
              }
            : undefined
        }
        onRenderedTextChange={setShown}
        onHighlightLayout={onHighlightLayout}
      />
    </View>
  );
}
