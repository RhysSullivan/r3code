import { createUserPresence } from "@t3tools/client-runtime/push/user-presence";
import type * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../../connection/runtime";
import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";

export const pushClient = {
  label: "mobile",
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  run: <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromiseExit(effect),
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
};

export const { reportThere, reportSeen, noteUserTouch, wasTouchWithin, onUserTouch } =
  createUserPresence(pushClient);
