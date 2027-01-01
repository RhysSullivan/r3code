import { HoldDragView } from "app-t3uikit";
import { type ReactNode, useCallback, useLayoutEffect, useRef } from "react";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

import { flattenMenu, type MenuEntry } from "./ContextMenu.tsx";

interface NativeProps extends SharedViewProps {
  canHold?: boolean;
  bottomInset?: number;
  accessibilityMenu?: ReturnType<typeof flattenMenu>;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    HoldDragView: { view: HoldDragView; props: NativeProps };
  }
}

const NativeHoldDrag = registerView("HoldDragView", () => new HoldDragView(), {
  ...viewPropsSetters,
  canHold: (view, value) => {
    view.canHold = value ?? false;
  },
  bottomInset: (view, value) => {
    view.bottomInset = value ?? 0;
  },
  accessibilityMenu: (view, value) => {
    view.accessibilityMenu = value ?? [];
  },
});

export interface HoldDragHandlers {
  /**
   * Picked up, with where the finger is from the top of the row. Answers how far the row can go up
   * and down.
   */
  readonly onStart: (y: number) => { readonly above: number; readonly below: number };
  /** How far the row is from where it was, scrolling included. True for a light tick. */
  readonly onMove: (distance: number) => boolean;
  readonly onEnd: (cancelled: boolean) => void;
  /** An entry of `accessibilityMenu` was chosen. */
  readonly onAction: (id: string) => void;
}

/**
 * A row that is picked up by holding it (iOS only). One native press covers a drag and a hold that
 * opens a menu, so the two never compete for the touch. Taps and scrolling go on as usual.
 */
export function HoldDrag(
  props: Omit<SharedViewProps, "children"> &
    HoldDragHandlers & {
      readonly canHold: boolean;
      /** What covers the bottom of the list, where it starts to scroll under the finger. */
      readonly bottomInset?: number;
      /** What holding and dragging do, for VoiceOver, which can do neither. */
      readonly accessibilityMenu: ReadonlyArray<MenuEntry>;
      readonly children?: ReactNode;
    },
) {
  const { onStart, onMove, onEnd, onAction, accessibilityMenu, ...viewProps } = props;
  const handlers = useRef<HoldDragHandlers>({ onStart, onMove, onEnd, onAction });
  useLayoutEffect(() => {
    handlers.current = { onStart, onMove, onEnd, onAction };
  });
  const ref = useCallback((view: HoldDragView | null) => {
    if (view === null) return;
    view.setOnStart((y) => {
      const { above, below } = handlers.current.onStart(y);
      view.setRoom(above, below);
    });
    view.setOnMove((distance) => {
      if (handlers.current.onMove(distance)) view.tick();
    });
    view.setOnEnd((cancelled) => handlers.current.onEnd(cancelled));
    view.setOnAccessibilityAction((id) => handlers.current.onAction(id));
    return () => {
      view.setOnStart(undefined);
      view.setOnMove(undefined);
      view.setOnEnd(undefined);
      view.setOnAccessibilityAction(undefined);
    };
  }, []);
  return (
    <NativeHoldDrag {...viewProps} accessibilityMenu={flattenMenu(accessibilityMenu)} ref={ref} />
  );
}
