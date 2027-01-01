import { createDirectPush } from "@t3tools/client-runtime/push/direct-push";
import { createPushToken } from "@t3tools/client-runtime/push/push-token";
import * as Application from "expo-application";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

import { runtime } from "../../lib/runtime";
import { foregroundReturnsAtom } from "../../state/threads";
import { workspaceConnections } from "../../state/workspace";
import { requestAgentNotificationPermission } from "./notificationPermissions";
import { onUserTouch, pushClient, reportThere, wasTouchWithin } from "./userPresence";

const pushToken = createPushToken(Notifications);

const directPush = createDirectPush({
  ...pushClient,
  environmentsAtom: workspaceConnections.environmentsAtom,
  foregroundReturnsAtom,
  presence: { onUserTouch, reportThere, wasTouchWithin },
  platform: {
    isSupported: Platform.OS === "ios",
    appState: () => AppState.currentState,
    askPermission: async () =>
      (await runtime.runPromise(requestAgentNotificationPermission)).type === "granted",
    readAddress: async () => {
      const service = await Application.getIosPushNotificationServiceEnvironmentAsync();
      const token = await pushToken.read();
      const bundleId = Application.applicationId;
      if (token.type !== "ios" || service === null || bundleId === null) return null;
      // Without it the phone gets the alerts of our other app as well, which beats getting none.
      const phone = await Application.getIosIdForVendorAsync().catch(() => null);
      return {
        token: token.data,
        service: service === "development" ? "sandbox" : "production",
        bundleId,
        ...(phone === null ? {} : { phone }),
      };
    },
    onAddressMoved: pushToken.onMoved,
    shownAlerts: () => Notifications.getPresentedNotificationsAsync(),
    dismissAlert: (identifier) => Notifications.dismissNotificationAsync(identifier),
  },
});

export const {
  environmentIdsAtom: directPushEnvironmentIdsAtom,
  registeredAtom: directPushRegisteredAtom,
  register: registerForDirectPush,
  install: installDirectPush,
} = directPush;
