import * as Updates from "expo-updates";
// Metro namespace imports evaluate unrelated React Native getters, including unavailable native modules.
import { AppState } from "react-native";
import { getMessages, msg } from "gt-react-native";
import {
  type AppStateSource,
  type AppUpdateCheckOptions,
  type AppUpdateClient,
  type AppUpdateDeferral,
  type AppUpdateEnvironment,
  createAppUpdateDeferral,
  deferredInstallTriggers,
  installAppUpdateChecks as installSharedAppUpdateChecks,
  PERSONAL_INSTALL_PROMPT_AFTER_MS,
  runAppUpdateCheck as runSharedAppUpdateCheck,
} from "@t3tools/client-runtime/app-updates";

const appUpdateDeferral = createAppUpdateDeferral();
const personalRuntime = Updates.runtimeVersion?.startsWith("t3-personal-ios-") === true;

/** Expo's development launcher reports updates as enabled even though its OTA APIs reject. */
export function isAppUpdateCheckAvailable(client: Pick<AppUpdateClient, "isEnabled"> = Updates) {
  return client.isEnabled && !(typeof __DEV__ !== "undefined" && __DEV__);
}

const appState: AppStateSource = {
  current: () => AppState.currentState,
  subscribe: (listener) => {
    const subscription = AppState.addEventListener("change", listener);
    return () => subscription.remove();
  },
};

async function defaultConfirmInstallNow(): Promise<boolean> {
  const m = await getMessages();
  const Dialog = await import("../../components/ui/Dialog");
  return new Promise<boolean>((resolve) => {
    Dialog.alert(
      m(msg("Update ready")),
      m(
        msg(
          "A new version has been downloaded and installs automatically the next time you leave the app. Install it now instead?",
        ),
      ),
      [
        { onPress: () => resolve(false), style: "cancel", text: m(msg("Later")) },
        { onPress: () => resolve(true), text: m(msg("Install Now")) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

async function defaultFlushPendingWrites(): Promise<void> {
  const results = await Promise.allSettled([
    import("../../state/use-composer-drafts").then((drafts) => drafts.flushComposerDrafts()),
    import("../../state/thread-outbox").then((outbox) => outbox.flushThreadOutbox()),
  ]);
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failed) throw failed.reason;
}

async function defaultIsSafeToRestartInBackground(): Promise<boolean> {
  const { isForegroundHandoffActive } = await import("../../lib/foreground-handoff");
  if (isForegroundHandoffActive()) return false;
  return AppState.currentState === "background";
}

const defaultAppUpdateEnvironment: AppUpdateEnvironment = {
  getMessages,
  confirmInstallNow: defaultConfirmInstallNow,
  flushPendingWrites: defaultFlushPendingWrites,
  isSafeToRestartInBackground: defaultIsSafeToRestartInBackground,
  ...deferredInstallTriggers(
    appState,
    personalRuntime ? PERSONAL_INSTALL_PROMPT_AFTER_MS : 30 * 60 * 1000,
  ),
};

export async function runAppUpdateCheck(
  options: Partial<AppUpdateCheckOptions> = {},
): Promise<void> {
  const client = options.client ?? Updates;
  if (!isAppUpdateCheckAvailable(client)) return;
  await runSharedAppUpdateCheck({
    ...options,
    client,
    deferral: options.deferral ?? appUpdateDeferral,
    environment: options.environment ?? defaultAppUpdateEnvironment,
  });
}

export function installAppUpdateChecks(
  client: AppUpdateClient = Updates,
  deferral: AppUpdateDeferral = appUpdateDeferral,
  personal = personalRuntime,
): () => void {
  if (!isAppUpdateCheckAvailable(client)) return () => undefined;
  return installSharedAppUpdateChecks({
    client,
    deferral,
    environment: defaultAppUpdateEnvironment,
    appState,
    personal,
  });
}
