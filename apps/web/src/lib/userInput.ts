/** Not moves of the cursor: apps that keep a computer awake make one each minute, all night. */
export const USER_INPUTS = ["pointerdown", "keydown", "wheel"] as const;

/**
 * Whether the user did this, and not an agent. In the user's own browser those work in tabs that
 * are not in front, and on a server in a browser without a screen. Taken for away by mistake the
 * user gets an alert too many, the other way round they miss one.
 */
export function isFromUser({
  isTrusted,
  view,
}: Pick<Event, "isTrusted"> & { readonly view?: Window | null }): boolean {
  const page = view?.document ?? document;
  return (
    isTrusted &&
    page.visibilityState === "visible" &&
    page.hasFocus() &&
    !navigator.userAgent.includes("HeadlessChrome")
  );
}
