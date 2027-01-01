import { OutputTextView } from "app-t3uikit";
import { Platform } from "nitro-ui-core";
import {
  registerView,
  ScrollView,
  type SharedViewProps,
  Text,
  viewPropsSetters,
} from "nitro-ui-renderer";
import { useMemo } from "react";

import { useAppearanceTypography } from "./fonts.ts";
import type { OutputSpan } from "./outputSpans.ts";
import { useTheme } from "./theme.ts";

interface NativeProps extends SharedViewProps {
  spansJson?: string;
  color?: string;
  fontName?: string;
  maxHeight?: number;
  lineHeight?: number;
  followsEnd?: boolean;
  fontSize?: number;
  wraps?: boolean;
  isInteractive?: boolean;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    OutputTextView: { view: OutputTextView; props: NativeProps };
  }
}

const FONT_SIZE = 12;
const LINE_HEIGHT = 18;

const NativeOutputText = registerView("OutputTextView", () => new OutputTextView(), {
  ...viewPropsSetters,
  spansJson: (view, value) => {
    view.spansJson = value ?? "[]";
  },
  color: (view, value) => {
    view.color = value ?? "";
  },
  fontName: (view, value) => {
    view.fontName = value ?? "";
  },
  maxHeight: (view, value) => {
    view.maxHeight = value ?? 240;
  },
  lineHeight: (view, value) => {
    view.lineHeight = value ?? LINE_HEIGHT;
  },
  fontSize: (view, value) => {
    view.fontSize = value ?? FONT_SIZE;
  },
  wraps: (view, value) => {
    view.wraps = value ?? true;
  },
  isInteractive: (view, value) => {
    view.isInteractive = value ?? true;
  },
  followsEnd: (view, value) => {
    view.followsEnd = value ?? false;
  },
});

/** What a tool was called with or printed: monospaced, in color, selectable, scrolling by itself. */
export function OutputText(props: {
  readonly spans: ReadonlyArray<OutputSpan>;
  readonly maxHeight?: number;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  /** `false` keeps every line on one row; the view is then as wide as its longest line. */
  readonly wraps?: boolean;
  /** `false` leaves every touch to the views around it. */
  readonly selectable?: boolean;
  /** For output that is still coming: shows its end, unless the user scrolled away from there. */
  readonly followsEnd?: boolean;
}) {
  const theme = useTheme();
  const { monoFont, nativeMonoFont } = useAppearanceTypography();
  const { spans, maxHeight = 240, fontSize = FONT_SIZE, lineHeight = LINE_HEIGHT } = props;
  const spansJson = useMemo(() => JSON.stringify(spans), [spans]);
  if (Platform.OS !== "ios") {
    return (
      <ScrollView layout={{ maxHeight }} isNestedScrollingEnabled>
        <Text fontSize={fontSize} lineHeight={lineHeight} color={theme.muted} font={monoFont}>
          {spans.map(({ text }) => text).join("")}
        </Text>
      </ScrollView>
    );
  }
  return (
    <NativeOutputText
      spansJson={spansJson}
      color={theme.muted}
      fontName={nativeMonoFont}
      maxHeight={maxHeight}
      fontSize={fontSize}
      lineHeight={lineHeight}
      wraps={props.wraps ?? true}
      isInteractive={props.selectable ?? true}
      followsEnd={props.followsEnd ?? false}
    />
  );
}
