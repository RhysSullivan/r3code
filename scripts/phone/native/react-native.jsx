export {
  ActivityIndicator,
  Alert,
  Animated,
  AppRegistry,
  BackHandler,
  Easing,
  FlatList,
  I18nManager,
  Image,
  Keyboard,
  Linking,
  NativeEventEmitter,
  NativeModules,
  PanResponder,
  PixelRatio,
  SectionList,
  Share,
  StyleSheet,
  UIManager,
  Vibration,
  findNodeHandle,
  processColor,
  unstable_createElement,
  useWindowDimensions,
  LogBox,
  DeviceEventEmitter,
  Dimensions,
} from "react-native-web";
export * from "uniwind/components/index";
import {
  Animated,
  Platform as P,
  ScrollView as RawScroll,
  AccessibilityInfo as A,
} from "react-native-web";
import { ScrollView as UScroll } from "uniwind/components/ScrollView";
import { Pressable } from "uniwind/components/Pressable";
import { useCallback, useContext, useRef, useState } from "react";
import { Chrome } from "./chrome";
import { colorScheme as scheme, onColorScheme, useColorScheme } from "./color-scheme";
export const Platform = {
  ...P,
  OS: "ios",
  isPad: false,
  Version: "27.1",
  constants: { osVersion: "27.1" },
  select: (o) => ("ios" in o ? o.ios : "native" in o ? o.native : o.default),
};
export const AppState = {
  currentState: "active",
  isAvailable: true,
  addEventListener: () => ({ remove() {} }),
};
export const StatusBar = Object.assign(() => null, {
  setBarStyle() {},
  currentHeight: 0,
  pushStackEntry: () => ({}),
  popStackEntry() {},
});
export const Appearance = {
  getColorScheme: scheme,
  setColorScheme() {},
  addChangeListener: (tell) => ({ remove: onColorScheme(() => tell({ colorScheme: scheme() })) }),
};
export { useColorScheme };
export const AccessibilityInfo = {
  ...A,
  isReduceMotionEnabled: async () => true,
  isReduceTransparencyEnabled: async () => false,
  isBoldTextEnabled: async () => false,
  prefersCrossFadeTransitions: async () => false,
  announceForAccessibility() {},
  announceForAccessibilityWithOptions() {},
  setAccessibilityFocus() {},
  sendAccessibilityEvent() {},
  addEventListener: () => ({ remove() {} }),
};
export const useAnimatedValue = (value) => useState(() => new Animated.Value(value))[0];
export const TurboModuleRegistry = {
  get: () => null,
  getEnforcing: () => new Proxy({}, { get: () => () => undefined }),
};
export const DynamicColorIOS = (c) => (scheme() === "light" ? c.light : c.dark);
export const PlatformColor = () => "#888";
export const ToastAndroid = { show() {} };
export const requireNativeComponent = () => () => null;
export const codegenNativeComponent = () => () => null;
export const codegenNativeCommands = () => ({});
export const NativeAppEventEmitter = { addListener: () => ({ remove() {} }) };
export const Systrace = {
  beginEvent() {},
  endEvent() {},
};
export const InteractionManager = {
  runAfterInteractions(task) {
    if (typeof task === "function") task();
    else task?.gen?.();
    return Object.assign(Promise.resolve(), { cancel() {} });
  },
  createInteractionHandle: () => 1,
  clearInteractionHandle() {},
};
export { unstable_batchedUpdates } from "react-dom";
export const TouchableOpacity = Pressable,
  TouchableHighlight = Pressable,
  TouchableWithoutFeedback = Pressable,
  TouchableNativeFeedback = Pressable;
/**
 * The browser has no content insets: what iOS adds by itself becomes a border of the content. As on
 * iOS, offsets count from the content, so a list at its top stands at minus the inset.
 */
export function ScrollView({
  contentInset,
  contentInsetAdjustmentBehavior,
  contentContainerStyle,
  contentOffset,
  onScroll,
  ref,
  ...p
}) {
  const chrome = useContext(Chrome);
  const auto = contentInsetAdjustmentBehavior === "automatic" && !p.horizontal;
  const top = (contentInset?.top ?? 0) + (auto ? chrome.top : 0);
  const bottom = (contentInset?.bottom ?? 0) + (auto ? chrome.bottom : 0);
  const inset = useRef(top);
  inset.current = top;
  const attach = useCallback(
    (node) => {
      if (node && !node.phoneScrollTo) {
        node.phoneScrollTo = node.scrollTo;
        node.scrollTo = (to, x, animated) => {
          const target =
            typeof to === "object"
              ? to
              : {
                  y: to,
                  x,
                  animated,
                };
          node.phoneScrollTo({
            ...target,
            ...(target.y === undefined ? {} : { y: target.y + inset.current }),
          });
        };
      }
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [ref],
  );
  const scrolled = (event) => {
    const { nativeEvent } = event;
    const { contentOffset: at, contentSize: size, layoutMeasurement } = nativeEvent;
    const contentSize = {
      width: size.width,
      height: size.height - top - bottom,
    };
    onScroll({
      ...event,
      nativeEvent: {
        contentOffset: {
          x: at.x,
          y: at.y - top,
        },
        contentSize,
        layoutMeasurement,
      },
    });
  };
  const edges = {
    borderTopWidth: top,
    borderBottomWidth: bottom,
    borderColor: "transparent",
  };
  return (
    <UScroll
      {...p}
      ref={attach}
      onScroll={typeof onScroll === "function" && (top || bottom) ? scrolled : onScroll}
      contentContainerStyle={top || bottom ? [contentContainerStyle, edges] : contentContainerStyle}
    />
  );
}
export const VirtualizedList = RawScroll;
export default {};
