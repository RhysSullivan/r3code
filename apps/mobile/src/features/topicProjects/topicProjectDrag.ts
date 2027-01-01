const EDGE = 48;
const MAX_SCROLL_PER_MS = 0.5;

/** How far to scroll in `elapsed` milliseconds for a finger near an edge of the list. */
export function topicProjectScrollStep(
  fingerY: number,
  viewport: { readonly top: number; readonly bottom: number },
  elapsed: number,
): number {
  const above = viewport.top + EDGE - fingerY;
  const below = fingerY - (viewport.bottom - EDGE);
  const depth = above > 0 ? -above : below > 0 ? below : 0;
  return Math.max(-1, Math.min(1, depth / EDGE)) * MAX_SCROLL_PER_MS * elapsed;
}
