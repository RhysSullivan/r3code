import { useIsFocused } from "@react-navigation/native";

import { useIsTabShown } from "./v5-workspace-context";

/** On screen: the route has the focus, and this is not the copy of it that a hidden tab keeps. */
export function useIsScreenShown(): boolean {
  const isTabShown = useIsTabShown();
  return useIsFocused() && isTabShown;
}
