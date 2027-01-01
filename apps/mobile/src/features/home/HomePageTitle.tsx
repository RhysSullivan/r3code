import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

type Pane = "screen" | "sidebar";

/** The name of a page of Home, which scrolls with its list, and what the user can do there. */
export function HomePageTitle(props: {
  readonly pane: Pane;
  readonly children: ReactNode;
  /** How many on it wait for the user. The label takes the place of the name. */
  readonly count?: { readonly text: string | null; readonly label: string };
  readonly action?: ReactNode;
}) {
  const sidebar = props.pane === "sidebar";
  return (
    <View className={cn("min-h-13 flex-row items-center", sidebar ? "pl-3" : "pl-5 pr-2")}>
      <Text
        accessibilityRole="header"
        accessibilityLabel={props.count?.label}
        numberOfLines={1}
        // Beside its actions a large text size leaves less room than the name needs.
        adjustsFontSizeToFit
        minimumFontScale={0.6}
        className={cn(
          "min-w-0 flex-1 text-2xl font-t3-bold",
          sidebar ? "text-drawer-foreground" : "text-foreground",
        )}
      >
        {props.children}
        {props.count?.text == null ? null : (
          <Text
            className={cn(
              "text-base font-normal tabular-nums",
              sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
            )}
          >
            {`  ${props.count.text}`}
          </Text>
        )}
      </Text>
      {props.action}
    </View>
  );
}

/** What the user can do with the page, beside its name. Adds to it unless it says otherwise. */
export function HomePageAction(props: {
  readonly pane: Pane;
  readonly icon?: "clock.arrow.circlepath";
  /** For one that stays on until the next tap. */
  readonly selected?: boolean;
  readonly label: string;
  readonly testID: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      className="size-12 items-center justify-center active:opacity-60"
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon ?? "plus"}
        size={20}
        tintColorClassName={
          props.selected
            ? "accent-primary-text"
            : props.pane === "sidebar"
              ? "accent-drawer-foreground"
              : "accent-foreground"
        }
        type="monochrome"
      />
    </Pressable>
  );
}
