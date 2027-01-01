import {
  type AppStateSource,
  type AppUpdateCheckOptions,
  type AppUpdateClient,
  type AppUpdateEnvironment,
  createAppUpdateDeferral,
  deferredInstallTriggers,
  installAppUpdateChecks as installSharedAppUpdateChecks,
  PERSONAL_INSTALL_PROMPT_AFTER_MS,
  runAppUpdateCheck as runSharedAppUpdateCheck,
} from "@t3tools/client-runtime/app-updates";
import { msg } from "gt-i18n";

import { ensureGTInitialized, m } from "../../i18n/messages.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { isRestartHeld, restartReleased } from "../../platform/restartGuard.ts";
import { areComposerDraftsSaved, flushComposerDrafts } from "../../state/composerDrafts.ts";
import { flushReviewDrafts } from "../../state/pullRequestReviewDrafts.ts";
import { flushThreadOutbox } from "../../state/threadOutbox.ts";
import { showAlert } from "../../ui/uikit.ts";
import { globalVoiceSession } from "../voice/voiceSession.ts";
import { nativeUpdates } from "./nativeUpdates.ts";
import { currentReloadPage, restartOnPage } from "./reloadPage.ts";
import { start } from "./start.ts";

const savePending = () =>
  Promise.all([flushComposerDrafts(), flushReviewDrafts(), flushThreadOutbox()]);
start.saveFirst(savePending);

const appState: AppStateSource = { current: currentAppState, subscribe: onAppStateChange };

const client: AppUpdateClient = {
  get isEnabled() {
    return nativeUpdates()?.isEnabled() === true;
  },
  checkForUpdateAsync: async () => ({
    isAvailable: (await nativeUpdates()?.check()) === true,
    isRollBackToEmbedded: false,
  }),
  fetchUpdateAsync: async () => ({
    isNew: (await nativeUpdates()?.fetch()) === true,
    isRollBackToEmbedded: false,
  }),
  reloadAsync: restartOnPage,
};

/** A picker, a sign-in or any sheet, a recording, a message on its way out. */
function isInTheMiddle(): boolean {
  const voice = globalVoiceSession.getSnapshot().state.phase;
  return (
    isRestartHeld() ||
    (voice !== "idle" && voice !== "error") ||
    nativeUpdates()?.isPresenting() === true
  );
}

/** The question takes the keyboard away, so it waits until nobody types. False once the app is left. */
function waitForAQuietMoment(): Promise<boolean> {
  return new Promise((resolve) => {
    const look = () => {
      if (currentAppState() === "background") resolve(false);
      else if (isInTheMiddle() || nativeUpdates()?.isTyping() === true) setTimeout(look, 1000);
      else resolve(true);
    };
    look();
  });
}

const environment: AppUpdateEnvironment = {
  getMessages: async () => {
    await ensureGTInitialized();
    return m;
  },
  confirmInstallNow: async () => {
    if (!(await waitForAQuietMoment())) return false;
    const choice = await showAlert(
      m(msg("Update ready")),
      m(
        msg(
          "A new version has been downloaded and installs automatically the next time you leave the app. Install it now instead?",
        ),
      ),
      [{ title: m(msg("Later")), style: "cancel" }, { title: m(msg("Install Now")) }],
    );
    return choice === 1;
  },
  flushPendingWrites: async () => {
    // Left the app, nobody waits here: the check below looks at the message once more.
    if (currentAppState() !== "background") await restartReleased(15_000);
    await savePending();
  },
  isSafeToRestartInBackground: async () =>
    currentAppState() === "background" &&
    !isInTheMiddle() &&
    areComposerDraftsSaved() &&
    currentReloadPage() !== undefined,
  ...deferredInstallTriggers(appState, PERSONAL_INSTALL_PROMPT_AFTER_MS),
};

const shared = { client, deferral: createAppUpdateDeferral(), environment };

export function isAppUpdateCheckAvailable(): boolean {
  return client.isEnabled;
}

export function runAppUpdateCheck(
  options: Pick<AppUpdateCheckOptions, "applyMode" | "onFailure" | "onStateChange">,
): Promise<void> {
  return runSharedAppUpdateCheck({ ...options, ...shared });
}

export function installAppUpdateChecks(): () => void {
  return installSharedAppUpdateChecks({ ...shared, appState, personal: true });
}
