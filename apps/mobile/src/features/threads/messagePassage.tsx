import { findPassage } from "@t3tools/shared/messageSubject";
import { createContext, use, useRef, useState, type RefObject } from "react";
import { View, type ViewInstance } from "react-native";
import type {
  HighlightLayoutEvent,
  RenderedTextChangeEvent,
  TextHighlight,
} from "react-native-enriched-markdown";

import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

/** Reports where something is in the window, now. */
export type MeasureInWindow = (
  report: (span: { readonly top: number; readonly height: number }) => void,
) => void;

/** The line a jump opens a message at. */
export interface MessagePassage {
  readonly text: string;
  /** Called once with how to find the line, which moves as the chat scrolls. */
  readonly onShown: (measure: MeasureInWindow) => void;
}

/** For the views that draw the message. */
export const MessagePassageContext = createContext<MessagePassage | null>(null);

const TINT_MS = 4_000;
const NO_HIGHLIGHTS: ReadonlyArray<TextHighlight> = [];
const TINT = { light: "rgba(59, 130, 246, 0.16)", dark: "rgba(59, 130, 246, 0.3)" };

/** Tints the line in the view that has it, and reports where it is, once. */
export function useMessagePassage(
  shown: RenderedTextChangeEvent | null,
  container: RefObject<ViewInstance | null>,
) {
  const passage = use(MessagePassageContext);
  const { themeAppearance } = useAppearancePreferences();
  const reported = useRef<typeof passage>(null);
  const [faded, setFaded] = useState<typeof passage>(null);
  const range =
    passage && passage !== faded && shown ? findPassage(shown.text, passage.text) : null;
  return {
    highlights: range
      ? [{ ...range, color: TINT[themeAppearance === "dark" ? "dark" : "light"], borderRadius: 4 }]
      : NO_HIGHLIGHTS,
    onHighlightLayout: ({ highlights }: HighlightLayoutEvent) => {
      const line = highlights[0];
      if (!line || passage === null || reported.current === passage) return;
      reported.current = passage;
      setTimeout(() => setFaded(passage), TINT_MS);
      passage.onShown((report) =>
        container.current?.measureInWindow((_x, y) =>
          report({ top: y + line.y, height: line.height }),
        ),
      );
    },
  };
}

/** Message text a jump can open at one of its lines. */
export function PassageMarkdownText(props: SelectableMarkdownTextProps) {
  const [shown, setShown] = useState<RenderedTextChangeEvent | null>(null);
  const container = useRef<ViewInstance>(null);
  const passage = useMessagePassage(shown, container);
  return (
    <View ref={container} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
      <SelectableMarkdownText {...props} {...passage} onRenderedTextChange={setShown} />
    </View>
  );
}
