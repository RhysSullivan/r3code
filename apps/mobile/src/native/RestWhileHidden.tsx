import { RegistryContext } from "@effect/atom-react";
import { type ReactNode, use, useLayoutEffect, useState } from "react";

import { createRestingRegistry } from "@t3tools/client-runtime/resting-registry";

/**
 * Keeps a page that stays mounted while another one shows from drawing every change nobody sees.
 * Each tab keeps its own copy of the open chat, so without this a phone draws each change once per
 * visited tab. Back on screen, it shows what is current before the next frame.
 */
export function RestWhileHidden(props: {
  readonly isHidden: boolean;
  readonly children: ReactNode;
}) {
  const { isHidden } = props;
  const source = use(RegistryContext);
  const [{ registry, setResting }] = useState(() => createRestingRegistry(source));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the store outside React whether this page is on screen, before the frame that shows it
  useLayoutEffect(() => setResting(isHidden), [setResting, isHidden]);
  return <RegistryContext value={registry}>{props.children}</RegistryContext>;
}
