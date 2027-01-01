/** Where a finger goes, or how fast, in points and points per second. */
export interface Movement {
  readonly x: number;
  readonly y: number;
}

/** So much more sideways than up or down that it isn't a slanted scroll. */
const SIDEWAYS = 1.2;
/** How far the speed of a finger carries the sidebar on after it lets go, in seconds. */
const CARRIES_ON = 0.2;

/** Whether a finger that begins to move is after the sidebar, and not after what is under it. */
export function isSidebarDrag(by: Movement, towards: "open" | "close" | "either"): boolean {
  const x = towards === "open" ? by.x : towards === "close" ? -by.x : Math.abs(by.x);
  return x > Math.abs(by.y) * SIDEWAYS;
}

/** How much of the sidebar shows with the finger this far from where it took hold. */
export function shownWhileDragged(from: number, by: number, width: number): number {
  return Math.min(width, Math.max(0, from + by));
}

/** Let go past the middle it opens, and with a flick that would take it there. Otherwise it returns. */
export function opensOnRelease(shown: number, speed: number, width: number): boolean {
  return shown + speed * CARRIES_ON > width / 2;
}

/**
 * The width iOS gives the sidebar (HybridNavigationSplit.syncDuoSplitBehavior). Beside the chat it
 * can end at the fold, which only a sidebar that was there tells.
 */
export function sidebarWidth(input: {
  readonly floats: boolean;
  readonly window: number;
  readonly lastBeside: number | undefined;
}): number {
  if (input.floats) return 350;
  return input.lastBeside ?? Math.min(380, Math.max(280, Math.round(input.window * 0.32)));
}
