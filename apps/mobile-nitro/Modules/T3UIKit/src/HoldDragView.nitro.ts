import { iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

import type { MenuItem } from "./ContextMenuView.nitro";

export * from "#nitro/HoldDragView";

/**
 * A row the user holds to pick up. One long press covers both the drag and the hold that opens a
 * menu, so the two never compete for the touch. An earlier movement scrolls the list and a tap
 * reaches the children. While held at an edge it scrolls the list around it. Its content stays
 * where it is: the listeners move it.
 */
@iOS({ language: "swift", implementation: { className: "HybridHoldDragView" } })
export declare class HoldDragView extends View {
  public constructor();

  canHold: boolean;

  /** What covers the bottom of the list beyond its own content inset, in points. */
  bottomInset: number;

  /** What holding and dragging do, for VoiceOver, which can do neither. */
  accessibilityMenu: MenuItem[];

  /** Picked up, with where the finger is from the top of this view. Call `setRoom` from it. */
  setOnStart(listener: ((y: number) => void) | undefined): void;

  /** How far the row is from where it was picked up, scrolling included. */
  setOnMove(listener: ((distance: number) => void) | undefined): void;

  /** Let go, or taken away by the system. */
  setOnEnd(listener: ((cancelled: boolean) => void) | undefined): void;

  /** An entry of `accessibilityMenu` was chosen. */
  setOnAccessibilityAction(listener: ((id: string) => void) | undefined): void;

  /** How far the held row can go up and down, where its distance and the scrolling stop. */
  setRoom(above: number, below: number): void;

  /** The light tick of a choice that changed. */
  tick(): void;
}
