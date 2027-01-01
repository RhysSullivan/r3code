import { type ReactElement, useEffect } from "react";
import { useRootContext } from "nitro-ui-renderer";

import { start } from "./start.ts";
import { noteFirstScreen } from "./startReport.ts";

let isUp = false;

/**
 * An update that never gets a screen on the display is taken back, so this waits for one: a page of a tab has
 * mounted, and the frame that holds it is through. Frames come from the display, so there are none in the background.
 */
function markFirstScreen(): void {
  if (isUp) return;
  isUp = true;
  requestAnimationFrame(() => {
    requestAnimationFrame(start.succeeded);
  });
}

function FirstScreen({ children }: { readonly children: ReactElement }) {
  const controller = useRootContext();
  useEffect(() => {
    markFirstScreen();
    noteFirstScreen(controller);
  }, [controller]);
  return children;
}

/** The `screenLayout` of every navigator that a tab opens with. */
export function firstScreenLayout({ children }: { readonly children: ReactElement }) {
  return <FirstScreen>{children}</FirstScreen>;
}
