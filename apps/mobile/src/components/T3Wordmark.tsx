import { SMALL_LOGO_PATH } from "@t3tools/shared/logo";
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

/** The logo without its tile, for icon sizes. */
export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg
      accessibilityLabel="T3"
      height={props.height}
      width={(props.height * 14) / 12}
      viewBox="1 2 14 12"
    >
      <ThemedPath
        d={SMALL_LOGO_PATH}
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
