import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AlertTake } from "@t3tools/contracts/chatNotification";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { WINDOW_ID } from "./userPresence";

const REQUEST_TIMEOUT_MS = 10_000;

/** The machines that decide by themselves which device of the user gets an alert. */
export const offeringEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
  [...get(environmentPresentations.serverConfigsAtom)].flatMap(([id, config]) =>
    config.environment.capabilities.alertOffers === true ? [id] : [],
  ),
).pipe(Atom.withLabel("web:alert-offers-environments"));

const offers = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:alert-offers",
  tag: WS_METHODS.subscribeAlertOffers,
  // An atom keeps only the last value of a chunk.
  transform: (stream) => stream.pipe(Stream.rechunk(1)),
});
/** What they have for this window. */
export const alertOffersAtom = (environmentId: EnvironmentId) =>
  offers({ environmentId, input: { window: WINDOW_ID } });

const take = createEnvironmentCommand(connectionAtomRuntime, {
  label: "environment-data:server:take-alert",
  execute: (payload: AlertTake) =>
    executeConnectedEnvironmentHttpRequest({
      group: "notifications",
      method: "POST",
      url: (urls) => urls.takeAlert(),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.takeAlert({ headers, payload }),
    }),
});
/** False when the phone has it already, or nobody could be asked. */
export const takeAlert = async (environmentId: EnvironmentId, key: string): Promise<boolean> => {
  const result = await Effect.runPromiseExit(
    take.run(appAtomRegistry, { environmentId, input: { window: WINDOW_ID, key } }),
  );
  return Exit.isSuccess(result) && result.value.isYours;
};
