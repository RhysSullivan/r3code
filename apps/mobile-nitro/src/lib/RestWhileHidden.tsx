import { RegistryContext } from "@effect/atom-react";
import { createRestingRegistry } from "@t3tools/client-runtime/resting-registry";
import { type ReactNode, use, useLayoutEffect, useState } from "react";

/**
 * Keeps a page that stays mounted while another one shows from drawing every change nobody sees.
 * Back on screen, it shows what is current before the next frame.
 */
export function RestWhileHidden(props: {
  readonly isHidden: boolean;
  readonly children: ReactNode;
}) {
  const { isHidden } = props;
  const source = use(RegistryContext);
  const [{ registry, setResting }] = useState(() => createRestingRegistry(source));
  useLayoutEffect(() => setResting(isHidden), [setResting, isHidden]);
  return <RegistryContext value={registry}>{props.children}</RegistryContext>;
}
