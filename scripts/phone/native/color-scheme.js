import { useSyncExternalStore } from "react";
/** The phone's own light or dark mode, which the app follows. */
const light = matchMedia("(prefers-color-scheme: light)");
export const colorScheme = () => (light.matches ? "light" : "dark");
export const onColorScheme = (tell) => {
  light.addEventListener("change", tell);
  return () => light.removeEventListener("change", tell);
};
export const useColorScheme = () => useSyncExternalStore(onColorScheme, colorScheme);
