import { useGT, useMessages } from "gt-react-native";
import type { ComponentProps } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { isHomePage } from "../../layout/workspace/navigation-tab-order";
import {
  NAVIGATION_TAB_ICONS,
  useEnabledNavigationTabs,
  WORKSPACE_TAB_LABELS,
} from "../../layout/workspace/navigation-tabs";
import { useSelectWorkspaceTab } from "../../layout/workspace/useSelectWorkspaceTab";

export const SIDEBAR_FOOTER_HEIGHT = 48;

/** The pages that are no part of Home, at the bottom of the sidebar as on the desktop. */
export function SidebarFooter(props: { readonly bottomInset: number }) {
  const gt = useGT();
  const m = useMessages();
  const selectTab = useSelectWorkspaceTab();
  const pages = useEnabledNavigationTabs().filter((tab) => !isHomePage(tab));
  return (
    <View
      testID="sidebar-footer"
      className="absolute inset-x-0 bottom-0 flex-row items-start bg-drawer px-2"
      style={{ height: SIDEBAR_FOOTER_HEIGHT + props.bottomInset }}
    >
      <FooterButton icon="gearshape" label={gt`Settings`} onPress={() => selectTab("settings")} />
      {pages.map((page) => (
        <FooterButton
          key={page}
          icon={NAVIGATION_TAB_ICONS[page]}
          label={m(WORKSPACE_TAB_LABELS[page])}
          onPress={() => selectTab(page)}
        />
      ))}
    </View>
  );
}

function FooterButton(props: {
  readonly icon: ComponentProps<typeof SymbolView>["name"];
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      className="size-12 items-center justify-center active:opacity-60"
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={19}
        tintColorClassName="accent-drawer-foreground-muted"
        type="monochrome"
      />
    </Pressable>
  );
}
