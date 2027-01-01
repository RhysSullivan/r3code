import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { showThreadEnd } from "@t3tools/client-runtime/thread-message-jump";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { forgetTimelinePlace } from "../components/chat/timelineScrollAnchoring";

/**
 * Call where the user opens a project: its chat shows the newest message, wherever it was left.
 * Other threads open where they were left, and a link to a message opens at that message.
 */
export function showProjectChatEnd(chatRef: ScopedThreadRef): void {
  const threadKey = scopedThreadKey(chatRef);
  forgetTimelinePlace(threadKey);
  showThreadEnd(threadKey);
}
