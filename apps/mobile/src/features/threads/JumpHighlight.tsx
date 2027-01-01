import { useEffect, useRef } from "react";
import type { ViewInstance } from "react-native";
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { cn } from "../../lib/cn";
import type { MeasureInWindow } from "./messagePassage";

/** Marks the message a jump landed on, for a moment. */
export function JumpHighlight(props: {
  /** Not where a line of the message is marked instead. */
  readonly tinted: boolean;
  /** How to find the message, which moves as the chat scrolls. Again whenever its size changes. */
  readonly onShown: (measure: MeasureInWindow) => void;
}) {
  const view = useRef<ViewInstance>(null);
  const opacity = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays once when a jump lands on this row
  useEffect(() => {
    opacity.set(
      withSequence(
        withTiming(1, { duration: 600 }),
        withDelay(1200, withTiming(0, { duration: 1200 })),
      ),
    );
  }, [opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return (
    <Reanimated.View
      ref={view as never}
      collapsable={false}
      onLayout={() =>
        props.onShown((report) =>
          view.current?.measureInWindow((_x, top, _width, height) => report({ top, height })),
        )
      }
      pointerEvents="none"
      style={style}
      className={cn("absolute inset-x-1 inset-y-0 rounded-xl", props.tinted && "bg-primary/15")}
    />
  );
}
