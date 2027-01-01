import { LOGO_GREEN, LOGO_NAME_PATH, SMALL_LOGO_PATH } from "@t3tools/shared/logo";
import { View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

/** The name in the logo's letters. */
export function BrandName(props: {
  readonly height: number;
  readonly accessibilityLabel?: string;
}) {
  return (
    <Svg
      accessible={props.accessibilityLabel !== undefined}
      accessibilityLabel={props.accessibilityLabel}
      height={props.height}
      width={(props.height * 194.935) / 49}
      viewBox="0 0 194.935 49"
    >
      <ThemedPath d={LOGO_NAME_PATH} colorClassName="accent-foreground" fill="currentColor" />
    </Svg>
  );
}

/** The app's icon beside its name, for a bar. `size` is the height of the icon. */
export function BrandLockup(props: { readonly size: number }) {
  return (
    <View className="flex-row items-center" style={{ gap: props.size * 0.375 }}>
      <Svg height={props.size} width={props.size} viewBox="0 0 16 16">
        <Rect width={16} height={16} rx={3.6} fill={LOGO_GREEN} />
        <Path d={SMALL_LOGO_PATH} fill="#fff" />
      </Svg>
      <BrandName height={props.size * 0.77} />
    </View>
  );
}
