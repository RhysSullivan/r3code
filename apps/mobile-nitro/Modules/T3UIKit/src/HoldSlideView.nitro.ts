import { iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/HoldSlideView";

/**
 * A control the user holds to slide to a choice drawn elsewhere, as apps/mobile's pan gesture with
 * `activateAfterLongPress`. An earlier movement or a tap reaches the children. Points are in the
 * window, as `getFrameInWindow` gives them.
 */
@iOS({ language: "swift", implementation: { className: "HybridHoldSlideView" } })
export declare class HoldSlideView extends View {
  public constructor();

  /** Turning it off while held cancels. */
  canHold: boolean;

  setOnStart(listener: ((x: number, y: number) => void) | undefined): void;

  setOnMove(listener: ((x: number, y: number) => void) | undefined): void;

  /** Let go, or taken away by the system. */
  setOnEnd(listener: ((x: number, y: number, cancelled: boolean) => void) | undefined): void;

  /** The light tick of a choice that changed. */
  tick(): void;
}
