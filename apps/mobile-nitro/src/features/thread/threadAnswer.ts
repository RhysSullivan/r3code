import { createThreadAnswer } from "@t3tools/client-runtime/state/thread-answer";
export type { ThreadAnswerRequest } from "@t3tools/client-runtime/state/thread-answer";
import { closeReply, openReply } from "../../state/openReply.ts";
export const {
  requestThreadAnswer,
  pendingThreadAnswer,
  cancelThreadAnswer,
  finishThreadAnswer,
  subscribeThreadAnswer,
} = createThreadAnswer({ now: () => Date.now(), closeReply, openReply });
