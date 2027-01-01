import { HoldSlideView } from "app-t3uikit";
import { type ReactNode, useCallback, useLayoutEffect, useRef } from "react";
import { Platform } from "nitro-ui-core";
import { registerView, type SharedViewProps, View, viewPropsSetters } from "nitro-ui-renderer";

interface NativeProps extends SharedViewProps {
  canHold?: boolean;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    HoldSlideView: { view: HoldSlideView; props: NativeProps };
  }
}

const NativeHoldSlide = registerView("HoldSlideView", () => new HoldSlideView(), {
  ...viewPropsSetters,
  canHold: (view, value) => {
    view.canHold = value ?? false;
  },
});

/** Points in the window. A handler returns true when what the finger points at changed. */
export interface HoldSlideHandlers {
  readonly onStart: (x: number, y: number) => boolean;
  readonly onMove: (x: number, y: number) => boolean;
  readonly onEnd: (x: number, y: number, cancelled: boolean) => void;
}

/** Holding the children slides to a choice; a tap still reaches them. */
export function HoldSlide(
  props: Omit<SharedViewProps, "children"> &
    HoldSlideHandlers & { readonly enabled: boolean; readonly children: ReactNode },
) {
  const { onStart, onMove, onEnd, enabled, ...viewProps } = props;
  const handlers = useRef<HoldSlideHandlers>({ onStart, onMove, onEnd });
  useLayoutEffect(() => {
    handlers.current = { onStart, onMove, onEnd };
  });
  const ref = useCallback((view: HoldSlideView | null) => {
    if (view === null) return;
    view.setOnStart((x, y) => {
      if (handlers.current.onStart(x, y)) view.tick();
    });
    view.setOnMove((x, y) => {
      if (handlers.current.onMove(x, y)) view.tick();
    });
    view.setOnEnd((x, y, cancelled) => handlers.current.onEnd(x, y, cancelled));
    return () => {
      view.setOnStart(undefined);
      view.setOnMove(undefined);
      view.setOnEnd(undefined);
    };
  }, []);
  // The native view exists on iOS only.
  if (Platform.OS !== "ios") return <View {...viewProps} />;
  return <NativeHoldSlide {...viewProps} canHold={enabled} ref={ref} />;
}
