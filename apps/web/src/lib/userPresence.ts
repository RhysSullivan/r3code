import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UserPresence } from "@t3tools/contracts/chatNotification";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { isFromUser, USER_INPUTS } from "./userInput";
import { randomUUID } from "./utils";

const REQUEST_TIMEOUT_MS = 10_000;
/** Short, since the device used last gets the alerts. */
const SAY_AGAIN_MS = 5_000;

/** This page, whose pop-outs belong to it. The machines offer it what comes while the user is here. */
export const WINDOW_ID = randomUUID();

const listeningAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
  [...get(environmentPresentations.serverConfigsAtom)].flatMap(([id, config]) =>
    config.environment.capabilities.userPresence === true ? [id] : [],
  ),
).pipe(Atom.withLabel("web:user-presence-environments"));

const report = createEnvironmentCommand(connectionAtomRuntime, {
  label: "environment-data:server:report-presence",
  execute: (payload: UserPresence) =>
    executeConnectedEnvironmentHttpRequest({
      group: "notifications",
      method: "POST",
      url: (urls) => urls.reportPresence(),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.reportPresence({ headers, payload }),
    }),
});

let inputAt = Number.NEGATIVE_INFINITY;
export const wasInputWithin = (ms: number) => performance.now() - inputAt < ms;

/** The user had these messages of a chat in front of them. */
export function reportSeen(
  { environmentId, threadId }: ScopedThreadRef,
  ids: ReadonlyArray<string>,
) {
  if (!appAtomRegistry.get(listeningAtom).includes(environmentId)) return;
  void Effect.runPromiseExit(
    report.run(appAtomRegistry, {
      environmentId,
      input: { on: "computer", sees: { threadId, ids: ids.slice(0, 100) } },
    }),
  );
}

/**
 * Tells the machines while the user does something here, so that alerts come here meanwhile.
 * A window that is only open says nothing.
 */
export function startUserPresence(): () => void {
  const stopReading = appAtomRegistry.mount(listeningAtom);
  let saidAt = Number.NEGATIVE_INFINITY;
  const say = (event: Event) => {
    if (!isFromUser(event)) return;
    inputAt = performance.now();
    if (inputAt - saidAt < SAY_AGAIN_MS) return;
    saidAt = performance.now();
    for (const environmentId of appAtomRegistry.get(listeningAtom)) {
      // One that is out of reach takes the user to be away, and alerts them.
      void Effect.runPromiseExit(
        report.run(appAtomRegistry, {
          environmentId,
          input: { on: "computer", window: WINDOW_ID },
        }),
      );
    }
  };
  /** Adding it again changes nothing, and a pop-out takes it along when it closes. */
  const listenTo = (view: Window) => {
    for (const input of USER_INPUTS) {
      view.addEventListener(input, say, { capture: true, passive: true });
    }
  };
  listenTo(window);
  const stopPopouts = useThreadPopoutStore.subscribe(({ popouts }) => {
    for (const popout of popouts) listenTo(popout.window);
  });
  return () => {
    stopReading();
    stopPopouts();
    for (const input of USER_INPUTS) window.removeEventListener(input, say, { capture: true });
  };
}
