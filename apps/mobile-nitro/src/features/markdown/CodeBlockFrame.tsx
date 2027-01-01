import { flattenThemeColor, themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import type { ReactNode } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { DEFAULT_BASE_FONT_SIZE, resolveMarkdownFontSizes } from "../../state/preferences.logic.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";
import type { MarkdownStyleVariant } from "./markdownStyle.ts";

const HAIRLINE = 1 / 3;
/** apps/mobile's 14 pt icons 14 pt apart, with the space between them pressable too. */
const HEADER_BUTTON = {
  width: 28,
  height: 32,
  alignItems: "center",
  justifyContent: "center",
} as const;

/** The colours apps/mobile gives a code block, opaque because the native SVG reader takes no alpha. */
function blockColors(theme: Theme, variant: MarkdownStyleVariant | undefined) {
  const v = theme.variables;
  const bubble = variant === "userBubble";
  const surface = flattenThemeColor(
    v[bubble ? "--color-user-bubble" : "--color-screen"],
    v["--color-screen"],
  );
  const background = flattenThemeColor(
    v[bubble ? "--color-md-user-fence-bg" : "--color-md-code-bg"],
    surface,
  );
  const text = flattenThemeColor(
    v[bubble ? "--color-user-bubble-foreground" : "--color-md-body"],
    surface,
  );
  const code = bubble ? text : flattenThemeColor(v["--color-md-code-text"], surface);
  const mix = (color: string, alpha: number) =>
    flattenThemeColor(themeColorWithAlpha(color, alpha), background);
  return {
    background,
    text,
    code,
    border: bubble ? text : flattenThemeColor(v["--color-md-hr"], surface),
    line: mix(code, 0.2),
    muted: mix(code, 0.6),
    link: flattenThemeColor(v["--color-md-link"], surface),
    mix,
  };
}

export type CodeBlockColors = ReturnType<typeof blockColors>;

export function useCodeBlockStyle(variant: MarkdownStyleVariant | undefined) {
  const theme = useTheme();
  const { appearance } = useAppearanceTypography();
  const sizes = resolveMarkdownFontSizes(
    appearance.baseFontSize || DEFAULT_BASE_FONT_SIZE,
    appearance.isCodeFontSizeCustom ? appearance.codeFontSize : null,
  );
  return {
    colors: blockColors(theme, variant),
    fontSize: sizes.codeBlock,
    lineHeight: sizes.codeBlockLineHeight,
  };
}

/** The renderer's code block border and header, for a closed fence that this app draws. */
export function CodeBlockFrame(props: {
  readonly label: string;
  readonly code: string;
  readonly variant?: MarkdownStyleVariant | undefined;
  /** Header buttons before Copy. */
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const { colors, fontSize } = useCodeBlockStyle(props.variant);
  return (
    <View
      layout={{ marginTop: 4, marginBottom: 4, borderWidth: HAIRLINE, overflow: "hidden" }}
      style={{ background: colors.background, borderColor: colors.border, cornerRadius: 8 }}
    >
      <View
        layout={{
          minHeight: 32,
          paddingLeft: 12,
          paddingRight: 5,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text fontSize={fontSize * 0.85} fontWeight="medium" color={colors.muted} numberOfLines={1}>
          {props.label}
        </Text>
        <View layout={{ flexDirection: "row", alignItems: "center" }}>
          {props.actions}
          <CodeBlockHeaderButton
            icon="doc.on.doc"
            label={m(msg("Copy code"))}
            color={colors.muted}
            onPress={() => copyText(props.code)}
          />
        </View>
      </View>
      <View layout={{ height: HAIRLINE }} style={{ background: colors.line }} />
      {props.children}
    </View>
  );
}

export function CodeBlockHeaderButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly color: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable accessibilityTitle={props.label} onPress={props.onPress} layout={HEADER_BUTTON}>
      <Icon name={props.icon} size={14} color={props.color} />
    </Pressable>
  );
}
