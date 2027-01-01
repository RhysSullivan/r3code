import type { ListedAgentGroup } from "@t3tools/client-runtime/agent-groups";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { TABULAR_FONT } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";

const ROW_LAYOUT = {
  gap: rem(0.125),
  paddingTop: rem(0.625),
  paddingBottom: rem(0.625),
  paddingLeft: rem(1),
  paddingRight: rem(0.75),
} as const;
const SCREEN_ROW_LAYOUT = {
  ...ROW_LAYOUT,
  marginLeft: rem(0.5),
  marginRight: rem(0.5),
} as const;
const NAME_LINE_LAYOUT = { flexDirection: "row", alignItems: "center", gap: rem(0.375) } as const;
const NAME_LAYOUT = { flex: 1, minWidth: 0 } as const;
const TIME_LAYOUT = { flexShrink: 0 } as const;
const MARK_SIZE = rem(0.5);
const MARK_LAYOUT = {
  position: "absolute",
  left: rem(0.25),
  top: rem(1.125),
  width: MARK_SIZE,
  height: MARK_SIZE,
} as const;

/** One group chat in the list: its name and its last word, shaped like a notification. */
export function GroupChatRow(props: {
  readonly pane: "screen" | "sidebar";
  readonly group: ListedAgentGroup;
  /** An agent wrote to the user in it, and they have not opened it since. */
  readonly isMentioned: boolean;
  /** Its chat is beside the list. */
  readonly isOpen: boolean;
  readonly onPress: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const textSize = useTextRoles();
  const { group, isMentioned, isOpen } = props;
  const { lastPost } = group;
  const bodySize = textSize("body");
  const line = group.closed
    ? [m(msg({ context: "a group chat that is over" })`Closed`), group.outcome]
        .filter(Boolean)
        .join(" · ")
    : lastPost === undefined
      ? group.purpose
      : `${lastPost.from}: ${lastPost.text}`;
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityTitle={[
        isMentioned ? m(msg("Mentioned you")) : null,
        group.name,
        group.private ? m(msg("Private")) : null,
        line,
      ]
        .filter(Boolean)
        .join(", ")}
      layout={props.pane === "screen" ? SCREEN_ROW_LAYOUT : ROW_LAYOUT}
      style={{
        cornerRadius: rem(0.75),
        ...(isOpen ? { background: theme.threadSelected } : {}),
      }}
    >
      {isMentioned ? (
        <View
          layout={MARK_LAYOUT}
          style={{ background: theme.primary, cornerRadius: MARK_SIZE / 2 }}
        />
      ) : null}
      <View layout={NAME_LINE_LAYOUT}>
        {group.private ? <Icon name="lock" size={13} color={theme.muted} /> : null}
        <Text
          fontSize={bodySize}
          lineHeight={Math.round((bodySize * 23) / 16)}
          fontWeight={isMentioned ? "bold" : "regular"}
          color={group.closed && !isMentioned ? theme.muted : theme.foreground}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={NAME_LAYOUT}
        >
          {group.name}
        </Text>
        <RelativeTimeText
          timestamp={group.lastPostAt}
          fontSize={textSize("footnote")}
          font={TABULAR_FONT}
          color={theme.muted}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={TIME_LAYOUT}
        />
      </View>
      <Text
        fontSize={textSize("footnote")}
        color={isMentioned ? theme.foreground : theme.muted}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {line}
      </Text>
    </Pressable>
  );
}
