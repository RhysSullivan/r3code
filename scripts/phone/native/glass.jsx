import { View } from "react-native";
import { isLight, useColorScheme } from "./look";
export const isGlassEffectAPIAvailable = () => true,
  isLiquidGlassAvailable = () => true;
export const GlassContainer = ({ spacing, ...p }) => <View {...p} />;
export const GlassView = ({
  glassEffectStyle,
  tintColor,
  colorScheme,
  isInteractive,
  style,
  ...p
}) =>
  useColorScheme() && (
    <View
      {...p}
      style={[
        {
          backdropFilter: "blur(16px)",
          backgroundColor: isLight() ? "rgba(250,250,252,.92)" : "rgba(40,40,43,.92)",
          borderWidth: 1,
          borderColor: isLight() ? "rgba(0,0,0,.08)" : "rgba(255,255,255,.13)",
        },
        style,
        typeof tintColor === "string" && tintColor !== "transparent"
          ? { backgroundColor: tintColor }
          : null,
      ]}
    />
  );
export const BlurView = ({ intensity, tint, ...p }) => <View {...p} />;
export const MaskedView = ({ maskElement, ...p }) => <View {...p} />;
export default MaskedView;
export const TextInputWrapper = ({ onPaste, ...p }) => <View {...p} />;
