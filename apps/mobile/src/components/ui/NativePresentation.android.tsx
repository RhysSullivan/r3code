import { View } from "react-native";

import type { PresentationSourceProps } from "./NativePresentation";

export function PresentationSource({
  identifier: _identifier,
  dragMedia: _dragMedia,
  ...props
}: PresentationSourceProps) {
  return <View {...props} />;
}
