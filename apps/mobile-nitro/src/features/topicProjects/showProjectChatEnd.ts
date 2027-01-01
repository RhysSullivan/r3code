import { showThreadEnd } from "@t3tools/client-runtime/thread-message-jump";

import { closeReply } from "../../state/openReply.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { projectCoordinatorKeysAtom } from "../../state/topicProjects.ts";
import { cancelThreadAnswer } from "../thread/threadAnswer.ts";
import { startWithConversation } from "./projectList.ts";

/**
 * Call where the user opens a chat, other than at a message of it. A project's chat then shows its
 * newest message, wherever it was left. Other threads stay where they are.
 */
export function showProjectChatEnd(threadKey: string): void {
  // Whatever message they answered there, they now open the chat itself.
  cancelThreadAnswer();
  closeReply();
  startWithConversation();
  if (appAtomRegistry.get(projectCoordinatorKeysAtom).has(threadKey)) showThreadEnd(threadKey);
}
