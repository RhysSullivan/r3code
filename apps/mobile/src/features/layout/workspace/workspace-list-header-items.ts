import type { NativeStackHeaderItem } from "@react-navigation/native-stack";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../../i18n/messages";
import { withNativeGlassHeaderItem } from "../native-glass-header-items";

/** The sidebar column's bar items, as native header items so the title can size around them. */
export function createWorkspaceListHeaderItems(input: {
  readonly onOpenSettings?: () => void;
  readonly resolve?: MessageResolver;
}): NativeStackHeaderItem[] {
  const resolve = input.resolve ?? mSource;
  return input.onOpenSettings
    ? [
        withNativeGlassHeaderItem({
          type: "button",
          axisBehavior: "horizontalOnly",
          label: resolve(msg("Settings")),
          accessibilityLabel: resolve(msg("Open settings")),
          icon: { type: "sfSymbol", name: "gearshape" },
          onPress: input.onOpenSettings,
        }),
      ]
    : [];
}
