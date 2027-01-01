import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Chrome, covered } from "./chrome";
import { pose, usePose } from "./pose";
export const SafeAreaInsetsContext = createContext(null);
export const SafeAreaFrameContext = createContext(null);
const same = (a, b) => a && ["top", "bottom", "left", "right"].every((k) => a[k] === b[k]);
export const initialWindowMetrics = {
  get insets() {
    return pose().insets;
  },
  get frame() {
    return {
      x: 0,
      y: 0,
      width: innerWidth,
      height: innerHeight,
    };
  },
};
export function useCovered(ref) {
  const { line } = useContext(Chrome);
  const p = usePose();
  const [v, set] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const go = () => {
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      const next = covered(r, line);
      set((c) => (same(c, next) ? c : next));
    };
    go();
    const o = new ResizeObserver(go);
    o.observe(el);
    return () => o.disconnect();
  }, [line, p]);
  return v;
}
export function SafeAreaProvider({ children, style, ...p }) {
  const ref = useRef(null);
  const v = useCovered(ref) ?? undefined;
  const z = usePose();
  return (
    <View {...p} ref={ref} style={[{ flex: 1 }, style]}>
      {v ? (
        <SafeAreaFrameContext
          value={{
            x: 0,
            y: 0,
            width: z.w,
            height: z.h,
          }}
        >
          <SafeAreaInsetsContext value={v}>{children}</SafeAreaInsetsContext>
        </SafeAreaFrameContext>
      ) : null}
    </View>
  );
}
export const useSafeAreaInsets = () => {
  const z = usePose();
  return useContext(SafeAreaInsetsContext) ?? z.insets;
};
export const useSafeAreaFrame = () => {
  const z = usePose();
  return {
    x: 0,
    y: 0,
    width: z.w,
    height: z.h,
  };
};
export function SafeAreaView({ edges = ["top", "bottom", "left", "right"], style, mode, ...p }) {
  const i = useSafeAreaInsets();
  const has = (e) => (Array.isArray(edges) ? edges.includes(e) : edges[e] && edges[e] !== "off");
  const kind = mode === "margin" ? "margin" : "padding";
  const o = {};
  for (const [e, n] of [
    ["top", "Top"],
    ["bottom", "Bottom"],
    ["left", "Left"],
    ["right", "Right"],
  ])
    if (has(e)) o[kind + n] = i[e];
  return <View {...p} style={[style, o]} />;
}
export const SafeAreaConsumer = SafeAreaInsetsContext.Consumer;
export const withSafeAreaInsets = (C) => (p) => <C {...p} insets={useSafeAreaInsets()} />;
