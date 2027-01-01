import { createChatNotificationAtoms } from "@t3tools/client-runtime/state/chat-notifications";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentPresentations, environmentShell } from "./environments.ts";
import { serverEnvironment } from "./server.ts";

/** What the ordinary chats of every machine have for the user, and changing it. */
export const {
  chatNotificationEnvironmentIdsAtom,
  chatNotificationPageAtom,
  changeChatNotification,
} = createChatNotificationAtoms({
  runtime: connectionAtomRuntime,
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
  shellStateAtom: environmentShell.stateValueAtom,
  workflowCountsAtom: serverEnvironment.workflowCounts,
});
