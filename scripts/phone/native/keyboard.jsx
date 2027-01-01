import { ScrollView, View } from "react-native";
import { makeMutable, useAnimatedReaction, useSharedValue } from "react-native-reanimated";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
const zero = makeMutable(0);
const state = {
  height: 0,
  isVisible: false,
  duration: 0,
  timestamp: 0,
  target: -1,
  type: "default",
  appearance: "dark",
};
export const KeyboardController = {
  isVisible: () => false,
  state: () => state,
  dismiss: async () => {
    document.activeElement?.blur();
  },
  setFocusTo() {},
  preload() {},
  setInputMode() {},
  setDefaultMode() {},
};
export const useKeyboardState = (f = (s) => s) => f(state);
export const KeyboardStickyView = ({ offset, enabled, ...p }) => <View {...p} />;
export const KeyboardAvoidingView = ({ behavior, keyboardVerticalOffset, enabled, ...p }) => (
  <View {...p} />
);
export const KeyboardProvider = (p) => p.children;
export const KeyboardEvents = { addListener: () => ({ remove() {} }) };
export const useReanimatedKeyboardAnimation = () => ({
  height: zero,
  progress: zero,
});
export const useKeyboardHandler = () => {},
  useFocusedInputHandler = () => {},
  useReanimatedFocusedInput = () => ({ input: makeMutable(null) }),
  useKeyboardController = () => ({
    setEnabled() {},
    enabled: true,
  });
export const KeyboardAwareScrollView = ScrollView,
  KeyboardGestureArea = View,
  KeyboardExtender = () => null,
  OverKeyboardView = (p) => (p.visible ? p.children : null);
export const AndroidSoftInputModes = {};
/** The chat's scroll view: it ends above the text box, whose height the list hands over. */
export function KeyboardChatScrollView({
  blankSpace,
  extraContentPadding,
  onContentInsetChange,
  contentInset,
  freeze,
  offset,
  keyboardLiftBehavior,
  applyWorkaroundForContentInsetHitTestBug,
  ref,
  ...props
}) {
  const none = useSharedValue(0);
  const blank = blankSpace ?? none;
  const extra = extraContentPadding ?? none;
  const [end, setEnd] = useState(0);
  useAnimatedReaction(
    () => Math.max(blank.value, extra.value),
    (next, before) => {
      if (next !== before) setEnd(next);
    },
    [blank, extra],
  );
  const bottom = (contentInset?.bottom ?? 0) + end;
  const top = contentInset?.top ?? 0;
  useEffect(
    () =>
      onContentInsetChange?.({
        top,
        bottom,
        left: 0,
        right: 0,
      }),
    [top, bottom],
  );
  // UIKit keeps a list that rests at its end there when the inset below it changes.
  const node = useRef(null);
  const before = useRef(bottom);
  useLayoutEffect(() => {
    const el = node.current?.getScrollableNode?.();
    const grown = bottom - before.current;
    before.current = bottom;
    if (el && grown && el.scrollHeight - grown - el.clientHeight - el.scrollTop < 60)
      el.scrollTop = el.scrollHeight;
  }, [bottom]);
  const attach = (it) => {
    node.current = it;
    if (typeof ref === "function") ref(it);
    else if (ref) ref.current = it;
  };
  return (
    <ScrollView
      {...props}
      ref={attach}
      contentInset={{
        ...contentInset,
        bottom,
      }}
    />
  );
}
