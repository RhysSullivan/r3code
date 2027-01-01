import { View } from "react-native";
import { ScrollView as S } from "react-native";
const chain = () =>
  new Proxy(function () {}, {
    get: (_t, k) =>
      k === "then" ? undefined : k === Symbol.toPrimitive ? () => "" : () => chain(),
    apply: () => chain(),
  });
export const Gesture = new Proxy({}, { get: () => () => chain() });
const holds = new WeakMap();
/** Only a pan that begins with a long press, such as holding the model button, is played. */
export const GestureDetector = ({ gesture, children }) => {
  const pan = holds.get(gesture);
  return pan ? <div {...heldPan(pan)}>{children}</div> : children;
};
export const GestureHandlerRootView = (p) => <View {...p} />;
export const usePanGesture = (pan) => {
  const gesture = chain();
  if (pan?.activateAfterLongPress && pan.enabled !== false) holds.set(gesture, pan);
  return gesture;
};
const heldPan = (pan) => {
  const at = (e) => ({ absoluteX: e.clientX, absoluteY: e.clientY });
  return {
    onPointerDown: (down) => {
      down.preventDefault();
      let isHeld = false;
      const timer = setTimeout(() => {
        isHeld = true;
        pan.onActivate(at(down));
      }, pan.activateAfterLongPress);
      const move = (e) => isHeld && pan.onUpdate(at(e));
      const up = (e) => {
        clearTimeout(timer);
        removeEventListener("pointermove", move);
        removeEventListener("pointerup", up);
        if (isHeld) pan.onFinalize({ ...at(e), canceled: false });
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
    },
  };
};
export const useNativeGesture = chain,
  useTapGesture = chain,
  useSimultaneousGestures = chain;
export const PointerType = {
    TOUCH: 0,
    STYLUS: 1,
    MOUSE: 2,
  },
  State = {},
  Directions = {};
export const ScrollView = S;
export const RectButton = (p) => <View {...p} />;
export const gestureHandlerRootHOC = (x) => x;
