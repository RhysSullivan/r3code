import {
  createHourlyCheck,
  fetchAppStoreUpdate,
  storePageUrl,
} from "@t3tools/client-runtime/app-store";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";

import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { openUrl, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { personalPairing } from "../connection/personalPairing.ts";
import { releasedBuild } from "./releasedBuild.ts";

export const storePlatform = Platform.OS === "ios" ? "ios" : "android";

/** Where our own builds are installed from. Null in a build without the list of machines, which has the App Store. */
export const installPage =
  personalPairing === null || personalPairing.approvedOnMac
    ? null
    : personalPairing.endpoint.replace(/pair$/, "");

/** The newer store release, or the number of our newer build, that this device can install, or null. */
export const storeUpdateAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:store-update"),
);

async function readStoreUpdate(): Promise<string | null> {
  if (Platform.OS === "android") {
    const versionCode = await t3Platform().readPlayStoreUpdate();
    return versionCode === undefined ? null : String(versionCode);
  }
  if (installPage !== null) {
    // "1.0.0 (9)"
    const installed = Number(/\((\d+)\)$/.exec(t3Platform().appVersion())?.[1]);
    return installed < releasedBuild.number ? String(releasedBuild.number) : null;
  }
  const build = t3Platform().getAppBuild();
  return fetchAppStoreUpdate({
    bundleId: build.bundleId,
    appVersion: build.version,
    osVersion: build.systemVersion,
  });
}

export function installStoreUpdateChecks(): () => void {
  const check = createHourlyCheck(async () => {
    appAtomRegistry.set(storeUpdateAtom, await readStoreUpdate());
  });
  // The lookup is a network call, so it stays out of cold launch, also when the app turns active
  // before launch has settled.
  const checkAfterLaunch = () => void whenLaunchSettled().then(check);
  checkAfterLaunch();
  return onAppStateChange((state) => {
    if (state === "active") checkAfterLaunch();
  });
}

export function openStorePage(): void {
  openUrl(installPage ?? storePageUrl(storePlatform));
}
