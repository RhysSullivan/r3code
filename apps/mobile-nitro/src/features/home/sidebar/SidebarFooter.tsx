import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  enabledNavigationTabs,
  isHomePage,
  NAVIGATION_TAB_LABELS,
  NAVIGATION_TAB_SYMBOLS,
} from "../../../navigation/navigationTabs.ts";
import { openAppLink } from "../../../navigation/rootNavigation.ts";
import { preferencesAtom } from "../../../state/preferences.ts";
import { useBottomInset } from "../../../ui/bottomInsets.ts";
import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { rem } from "../../../ui/typography.ts";

export const SIDEBAR_FOOTER_HEIGHT = 48;

/** The pages that are no part of Home, at the bottom of the sidebar as on the desktop. */
export function SidebarFooter() {
  const m = useMessages();
  const theme = useTheme();
  const bottomInset = useBottomInset();
  const pages = useAtomValue(preferencesAtom, (preferences) =>
    enabledNavigationTabs(preferences.navigationTabOrder, preferences.hiddenNavigationTabs)
      .filter((tab) => !isHomePage(tab))
      .join(","),
  );
  return (
    <View
      layout={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: SIDEBAR_FOOTER_HEIGHT + bottomInset,
        flexDirection: "row",
        alignItems: "flex-start",
        paddingLeft: rem(0.5),
        paddingRight: rem(0.5),
      }}
      style={{ background: theme.drawer }}
    >
      <FooterButton
        icon="gearshape"
        label={m(msg("Settings"))}
        onPress={() => openAppLink({ kind: "settings", screen: { name: "Settings" } })}
      />
      {pages.split(",").includes("usage") ? (
        <FooterButton
          icon={NAVIGATION_TAB_SYMBOLS.usage.icon}
          label={m(NAVIGATION_TAB_LABELS.usage)}
          onPress={() => openAppLink({ kind: "usage" })}
        />
      ) : null}
    </View>
  );
}

function FooterButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityTitle={props.label}
      layout={{ width: rem(3), height: rem(3), alignItems: "center", justifyContent: "center" }}
      onPress={props.onPress}
    >
      <Icon name={props.icon} size={19} color={theme.drawerForegroundMuted} />
    </Pressable>
  );
}
