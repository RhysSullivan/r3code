import { showThreadEnd } from "@t3tools/client-runtime/thread-message-jump";

import { appAtomRegistry } from "../../state/atom-registry";
import { closeReply } from "../../state/open-reply";
import { cancelThreadAnswer } from "../threads/threadAnswer";
import { projectCoordinatorKeysAtom } from "./topicProjectsApi";

/**
 * Call where the user opens a chat, other than at a message of it. A project's chat then shows its
 * newest message, wherever it was left. Other threads stay where they are.
 */
export function showProjectChatEnd(threadKey: string): void {
  // Whatever message they answered there, they now open the chat itself.
  cancelThreadAnswer();
  closeReply();
  if (appAtomRegistry.get(projectCoordinatorKeysAtom).has(threadKey)) showThreadEnd(threadKey);
}
