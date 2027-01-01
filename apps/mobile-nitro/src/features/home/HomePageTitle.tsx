import type { ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";

import { TABULAR_FONT } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";

type Pane = "screen" | "sidebar";

/** apps/mobile's `text-2xl`, which grows with the reader's text size as the other roles do. */
const TITLE_SHARE = 26 / 16;

const NAME_LAYOUT = {
  flex: 1,
  minWidth: 0,
  flexDirection: "row",
  alignItems: "baseline",
  gap: rem(0.5),
} as const;

/** The name of a page of Home, which scrolls with its list, and what the user can do there. */
export function HomePageTitle(props: {
  readonly pane: Pane;
  readonly children: string;
  /** How many on it wait for the user, already short. */
  readonly count?: string | null;
  readonly action?: ReactNode;
}) {
  const theme = useTheme();
  const textSize = useTextRoles();
  const sidebar = props.pane === "sidebar";
  return (
    <View
      layout={{
        minHeight: rem(3.25),
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: rem(sidebar ? 0.75 : 1.25),
        paddingRight: sidebar ? 0 : rem(0.5),
      }}
    >
      <View layout={NAME_LAYOUT}>
        <Text
          fontSize={Math.round(textSize("body") * TITLE_SHARE)}
          fontWeight="bold"
          color={sidebar ? theme.drawerForeground : theme.foreground}
          numberOfLines={1}
          layout={{ flexShrink: 1 }}
        >
          {props.children}
        </Text>
        {props.count == null ? null : (
          <Text
            font={TABULAR_FONT}
            fontSize={textSize("body")}
            color={sidebar ? theme.drawerForegroundMuted : theme.muted}
            numberOfLines={1}
            layout={{ flexShrink: 0 }}
          >
            {props.count}
          </Text>
        )}
      </View>
      {props.action}
    </View>
  );
}

const ACTION_SIZE = rem(3);

/** What the user can do with the page, beside its name. Adds to it unless it says otherwise. */
export function HomePageAction(props: {
  readonly pane: Pane;
  readonly icon?: "clock.arrow.circlepath";
  /** For one that stays on until the next tap. */
  readonly selected?: boolean;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityTitle={props.label}
      layout={{
        width: ACTION_SIZE,
        height: ACTION_SIZE,
        alignItems: "center",
        justifyContent: "center",
      }}
      onPress={props.onPress}
    >
      <Icon
        name={props.icon ?? "plus"}
        size={20}
        color={
          props.selected
            ? theme.primaryText
            : props.pane === "sidebar"
              ? theme.drawerForeground
              : theme.foreground
        }
      />
    </Pressable>
  );
}
