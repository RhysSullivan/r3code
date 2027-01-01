import { SECTION_TITLE_HEIGHT } from "@t3tools/client-runtime/home-section-places";
import type { ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";

import { TABULAR_FONT } from "../../../ui/fonts.ts";
import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { rem, useTextRoles } from "../../../ui/typography.ts";

const TITLE_LAYOUT = {
  height: SECTION_TITLE_HEIGHT,
  flexDirection: "row",
  alignItems: "center",
  paddingRight: rem(0.25),
} as const;
const NAME_LAYOUT = {
  height: SECTION_TITLE_HEIGHT,
  flex: 1,
  minWidth: 0,
  flexDirection: "row",
  alignItems: "center",
  gap: rem(0.5),
  paddingLeft: rem(0.75),
  paddingRight: rem(0.75),
} as const;
const COUNT_LAYOUT = { flexShrink: 0, marginLeft: -2 } as const;
const DOT_LAYOUT = { width: 6, height: 6 } as const;
const LINE_LAYOUT = { height: 1, minWidth: 8, flex: 1 } as const;
const ACTION_LAYOUT = {
  width: 40,
  height: 40,
  alignItems: "center",
  justifyContent: "center",
} as const;

/** The name of a part of the sidebar, which folds it, and what the user can do with all of it. */
export function SectionTitle(props: {
  readonly children: string;
  /** Undefined when there is nothing to fold. It is a name alone then. */
  readonly expanded: boolean | undefined;
  readonly onToggle: () => void;
  /** How many in it wait for the user. The label takes the place of the name. */
  readonly count?: { readonly text: string | null; readonly label: string };
  /** Says that something in it wants the user's eye. The label takes the place of the name. */
  readonly dot?: { readonly color: string; readonly label: string } | null;
  readonly action?: ReactNode;
}) {
  const theme = useTheme();
  const textSize = useTextRoles();
  const { count, dot } = props;
  return (
    <View layout={TITLE_LAYOUT}>
      <Pressable
        accessibilityTitle={count?.label ?? dot?.label ?? props.children}
        disabled={props.expanded === undefined}
        layout={NAME_LAYOUT}
        onPress={props.onToggle}
      >
        <Text
          fontSize={textSize("label")}
          fontWeight="medium"
          color={theme.drawerForegroundMuted}
          numberOfLines={1}
          layout={{ flexShrink: 1 }}
        >
          {props.children}
        </Text>
        {count?.text == null ? null : (
          <Text
            font={TABULAR_FONT}
            fontSize={textSize("label")}
            color={theme.drawerForegroundMuted}
            numberOfLines={1}
            layout={COUNT_LAYOUT}
          >
            {count.text}
          </Text>
        )}
        {dot ? (
          <View layout={DOT_LAYOUT} style={{ background: dot.color, cornerRadius: 3 }} />
        ) : null}
        <View layout={LINE_LAYOUT} style={{ background: theme.drawerBorder }} />
        {props.expanded === undefined ? null : (
          <Icon
            name={props.expanded ? "chevron.down" : "chevron.right"}
            size={11}
            color={theme.drawerForegroundMuted}
          />
        )}
      </Pressable>
      {props.action}
    </View>
  );
}

/** What the user can do with the section, beside its name. Adds to it unless it says otherwise. */
export function SectionAction(props: {
  readonly icon?: "clock.arrow.circlepath" | "checkmark";
  /** For one that stays on until the next tap. */
  readonly selected?: boolean;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable accessibilityTitle={props.label} layout={ACTION_LAYOUT} onPress={props.onPress}>
      <Icon
        name={props.icon ?? "plus"}
        size={15}
        color={props.selected ? theme.drawerForeground : theme.drawerForegroundMuted}
      />
    </Pressable>
  );
}
