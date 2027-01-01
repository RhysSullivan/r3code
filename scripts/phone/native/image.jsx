import { Image as I } from "react-native-web";
const Base = ({
  source,
  contentFit,
  tintColor,
  style,
  onLoad,
  onDisplay,
  placeholder,
  transition,
  cachePolicy,
  recyclingKey,
  ...p
}) => {
  const s =
    typeof source === "string" ? { uri: source } : Array.isArray(source) ? source[0] : source;
  return s?.uri || typeof s === "number" ? (
    <I
      {...p}
      source={s}
      resizeMode={
        contentFit === "contain" ? "contain" : contentFit === "fill" ? "stretch" : "cover"
      }
      style={[style, tintColor ? { tintColor } : null]}
      onLoad={() => {
        onLoad?.({
          source: {
            width: s.width ?? 0,
            height: s.height ?? 0,
            url: s.uri,
          },
        });
        onDisplay?.();
      }}
    />
  ) : null;
};
export const Image = Object.assign(Base, {
  prefetch: async () => true,
  clearMemoryCache: async () => true,
  clearDiskCache: async () => true,
  loadAsync: async () => ({}),
  getCachePathAsync: async () => null,
});
export const ImageBackground = Base;
export const useImage = () => null;
