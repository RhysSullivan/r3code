import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { SECTION_TITLE_HEIGHT } from "@t3tools/client-runtime/home-section-places";

/** The name of a part of the sidebar, which folds it, and what the user can do with all of it. */
export function SectionTitle(props: {
  readonly children: ReactNode;
  /** Undefined when there is nothing to fold. It is a name alone then. */
  readonly expanded: boolean | undefined;
  readonly onToggle: () => void;
  /** How many in it wait for the user. The label takes the place of the name. */
  readonly count?: { readonly text: string | null; readonly label: string };
  /** Says that something in it wants the user's eye. The label takes the place of the name. */
  readonly dot?: { readonly className: string; readonly label: string } | null;
  readonly action?: ReactNode;
}) {
  return (
    <View className="flex-row items-center pr-1" style={{ height: SECTION_TITLE_HEIGHT }}>
      <Pressable
        accessibilityRole={props.expanded === undefined ? "header" : "button"}
        accessibilityLabel={props.count?.label ?? props.dot?.label}
        accessibilityState={{ expanded: props.expanded }}
        disabled={props.expanded === undefined}
        className="h-full min-w-0 flex-1 flex-row items-center gap-2 px-3 active:opacity-60"
        onPress={props.onToggle}
      >
        <Text
          numberOfLines={1}
          className="shrink text-xs font-t3-medium text-drawer-foreground-muted"
        >
          {props.children}
        </Text>
        {props.count?.text == null ? null : (
          <Text className="-ml-0.5 shrink-0 text-xs tabular-nums text-drawer-foreground-muted">
            {props.count.text}
          </Text>
        )}
        {props.dot ? <View className={`size-1.5 rounded-full ${props.dot.className}`} /> : null}
        <View className="h-px min-w-2 flex-1 bg-drawer-border" />
        {props.expanded === undefined ? null : (
          <SymbolView
            name="chevron.down"
            size={11}
            tintColorClassName="accent-drawer-foreground-muted"
            type="monochrome"
            style={{ transform: [{ rotate: props.expanded ? "0deg" : "-90deg" }] }}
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
  readonly testID: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      className="size-10 items-center justify-center active:opacity-60"
      hitSlop={4}
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon ?? "plus"}
        size={15}
        tintColorClassName={
          props.selected ? "accent-drawer-foreground" : "accent-drawer-foreground-muted"
        }
        type="monochrome"
      />
    </Pressable>
  );
}
