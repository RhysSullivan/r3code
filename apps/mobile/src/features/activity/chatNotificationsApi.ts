import { createChatNotificationAtoms } from "@t3tools/client-runtime/state/chat-notifications";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentShell } from "../../state/shell";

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
