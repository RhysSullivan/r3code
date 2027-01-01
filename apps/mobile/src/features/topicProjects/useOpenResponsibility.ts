import {
  createResponsibilityOpener,
  createVisits,
  type ResponsibilityReply,
} from "@t3tools/client-runtime/responsibility-list";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";
import { useState } from "react";

import { closeReply } from "../../state/open-reply";
import { cancelThreadAnswer, requestThreadAnswer } from "../threads/threadAnswer";
import { questionOf } from "./questionOf";
import { useOpenFromList } from "./useOpenFromList";

const reply: ResponsibilityReply = {
  close: () => closeReply(),
  request: (threadKey, place, options) =>
    requestThreadAnswer(threadKey, place && questionOf(place), options),
  cancel: cancelThreadAnswer,
};

/** Takes the user to where an entry can be acted on or looked at. */
export function useOpenResponsibility(hostRef: ScopedThreadRef, isInspector: boolean) {
  const m = useMessages();
  const { openThread, openChat, isBeside } = useOpenFromList(hostRef, isInspector);
  const [beginVisit] = useState(createVisits);
  // Kept for the rows, which then say where they lead instead.
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const { open, openPlace } = createResponsibilityOpener({
    m,
    isBeside,
    openThread,
    openChat,
    reply,
    beginVisit,
    missing,
    setMissing,
  });
  return { missing, open, openPlace, openThread };
}
