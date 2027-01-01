import { Application } from "nitro-ui-renderer";

import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { nativeUpdates } from "./nativeUpdates.ts";
import { closeRootWindow } from "./rootWindow.ts";
import { tellServer } from "./serverReport.ts";
import { beginStart } from "./start.logic.ts";

/** This start of the JavaScript. Loading it ends an update that has already failed to start. */
export const start = beginStart({
  updates: nativeUpdates(),
  build: Number(/\((\d+)\)$/.exec(t3Platform().appVersion())?.[1]),
  appState: currentAppState,
  onAppState: onAppStateChange,
  closeWindow: closeRootWindow,
  reloadRuntime: () => Application.reloadRuntime(),
  onNextFrame: (listener) => void requestAnimationFrame(listener),
  // A number that Swift can't count to. Builds 9 and 10 have nothing else that ends them.
  endProcess: () => void t3Platform().randomBytes(Number.POSITIVE_INFINITY),
  tellServer,
});
