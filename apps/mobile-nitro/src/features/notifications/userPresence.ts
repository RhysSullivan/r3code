import { createUserPresence } from "@t3tools/client-runtime/push/user-presence";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";

export const pushClient = {
  label: "nitro",
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  run: <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromiseExit(effect),
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
};

const presence = createUserPresence(pushClient);
export const { reportThere, reportSeen, wasTouchWithin, onUserTouch } = presence;

/** Notes each touch, and that the app came to the front. */
export function installUserTouches(): () => void {
  t3Platform().setTouchListener(presence.noteUserTouch);
  const stop = onAppStateChange((state) => {
    if (state === "active") presence.noteUserTouch();
  });
  return () => {
    stop();
    t3Platform().setTouchListener(undefined);
  };
}
