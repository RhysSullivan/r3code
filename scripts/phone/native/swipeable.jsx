import { useImperativeHandle } from "react";
import { View } from "react-native";
export default function Swipeable({ children, containerStyle, childrenContainerStyle, ref }) {
  useImperativeHandle(
    ref,
    () => ({
      close() {},
      openLeft() {},
      openRight() {},
      reset() {},
    }),
    [],
  );
  return (
    <View style={containerStyle}>
      <View style={childrenContainerStyle}>{children}</View>
    </View>
  );
}
export const SwipeDirection = {
  LEFT: "left",
  RIGHT: "right",
};
