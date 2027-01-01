import { createAcknowledgedMessages } from "@t3tools/client-runtime/state/outbox-delivery";
import { appAtomRegistry } from "./atom-registry";
import type { AcknowledgedThreadMessage } from "./thread-outbox-model";
import { environmentThreadDetails } from "./threads";
export const {
  acknowledgedThreadMessagesAtom,
  retainAcknowledgedThreadMessage,
  forgetAcknowledgedThreadMessage,
  pruneCaughtUpAcknowledgedThreadMessages,
} = createAcknowledgedMessages<AcknowledgedThreadMessage>(appAtomRegistry, (ref) =>
  environmentThreadDetails.stateAtom(ref),
);
