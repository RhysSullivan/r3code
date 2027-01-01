import { createDirectPush } from "@t3tools/client-runtime/push/direct-push";
import { Platform } from "nitro-ui-core";

import { currentAppState } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { workspaceConnections } from "../../state/threadList.ts";
import { foregroundReturnsAtom } from "../../state/threads.ts";
import { onUserTouch, pushClient, reportThere, wasTouchWithin } from "./userPresence.ts";

const directPush = createDirectPush({
  ...pushClient,
  environmentsAtom: workspaceConnections.environmentsAtom,
  foregroundReturnsAtom,
  presence: { onUserTouch, reportThere, wasTouchWithin },
  platform: {
    isSupported: Platform.OS === "ios",
    appState: currentAppState,
    askPermission: async () => (await t3Platform().requestNotificationPermission()) === "granted",
    readAddress: async () => {
      const { apsEnvironment, bundleId, vendorId } = t3Platform().getAppBuild();
      return {
        token: await t3Platform().registerForPushNotifications(),
        service: apsEnvironment === "sandbox" ? "sandbox" : "production",
        bundleId,
        ...(vendorId === "" ? {} : { phone: vendorId }),
      };
    },
    shownAlerts: async () => JSON.parse(await t3Platform().getShownNotifications()),
    dismissAlert: (identifier) => t3Platform().dismissNotifications([identifier]),
  },
});

export const {
  /** The machines that alert this phone by themselves, without T3 Connect. */
  environmentIdsAtom: directPushEnvironmentIdsAtom,
  /** Which of them have this phone's address with Apple. */
  registeredAtom: directPushRegisteredAtom,
  /** Asks for permission where that is still open, and registers with every machine in reach. */
  register: registerForDirectPush,
  install: installDirectPush,
} = directPush;
