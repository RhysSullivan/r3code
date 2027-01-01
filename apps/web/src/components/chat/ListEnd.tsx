import { observeIntersection } from "../../lib/observeIntersection";

const NEAR = "600px 0px";

/**
 * Stands where a long list in a scroll area stops drawing, and asks for more once that comes near.
 * Give it a new `key` for each page, so one that still leaves it in sight loads the next.
 */
export function ListEnd({
  onNear,
  margin = NEAR,
}: {
  readonly onNear: () => void;
  /** How near, as the root margin of an intersection observer. */
  readonly margin?: string;
}) {
  return (
    <div
      aria-hidden
      className="h-px"
      ref={(element) => {
        if (!element) return;
        return observeIntersection(
          element,
          ({ isIntersecting }) => {
            if (isIntersecting) onNear();
          },
          { root: element.closest("[data-slot=scroll-area-viewport]"), rootMargin: margin },
        );
      }}
    />
  );
}
