import { MenuView } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import type { ReactElement } from "react";
import { Platform, View, type PressableProps, type StyleProp, type ViewStyle } from "react-native";

import type { useMediaActions } from "../state/mediaActions";
import { SymbolView } from "./ui/AppSymbol";
import { Menu } from "./ui/Menu";

export function MediaActionsMenu(props: {
  readonly media: ReturnType<typeof useMediaActions>;
  readonly inModal?: boolean;
  readonly dragActions?: "button" | "bar";
  readonly openOnLongPress?: boolean;
  readonly children?: ReactElement<PressableProps> | ReactElement;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  if (props.media.actions.length === 0) return props.children ?? null;
  // A long-press menu on the drag surface wins the lift gesture, even if the finger moves.
  if (Platform.OS === "ios" && props.dragActions) {
    if (props.dragActions === "bar") return props.children ?? null;
    return (
      <View style={props.style}>
        {props.children}
        <View className="absolute top-0 left-0">
          <MediaActionsMenu media={props.media} openOnLongPress={false}>
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`Media actions`}
              className="size-9 items-center justify-center"
            >
              <View className="size-6 items-center justify-center rounded-full bg-black/60">
                <SymbolView name="ellipsis" size={14} tintColor="#ffffff" type="monochrome" />
              </View>
            </View>
          </MediaActionsMenu>
        </View>
      </View>
    );
  }
  // Android's normal anchored menu lives in the app-root portal, behind native modals.
  const nativeAndroidMenu = props.inModal && Platform.OS === "android";
  const MediaMenu = nativeAndroidMenu ? MenuView : Menu;
  return (
    <MediaMenu
      title={props.media.title}
      style={props.style}
      shouldOpenOnLongPress={props.openOnLongPress ?? props.children !== undefined}
      actions={props.media.actions.map(({ id, title, disabled }) => ({
        id,
        title,
        attributes: { disabled: disabled ?? false },
      }))}
      onPressAction={({ nativeEvent }) => {
        props.media.actions.find(({ id }) => id === nativeEvent.event)?.run();
      }}
    >
      {props.children ?? (
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={gt`Media actions`}
          className="min-h-[44px] min-w-[44px] items-center justify-center rounded-md bg-black/60 android:min-h-[48px] android:min-w-[48px]"
        >
          <SymbolView name="ellipsis" size={20} tintColor="#ffffff" type="monochrome" />
        </View>
      )}
    </MediaMenu>
  );
}
