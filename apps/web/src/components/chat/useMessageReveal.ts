import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  finishThreadMessageJump,
  pendingJumpOf,
  subscribeThreadMessageJump,
  type ThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { AssistantCitationRequest } from "./AssistantCitationSource";
import { useCitedHistory } from "./citationProcedure";
import { reportMissedMessage } from "./missedMessage";

/**
 * What a thread's timeline has to show: the quote its location names, or a message something in
 * the app asked for since. Pages history toward it either way.
 */
export function useMessageReveal(
  threadRef: ScopedThreadRef,
  quoteRequest: AssistantCitationRequest | null,
) {
  const threadKey = scopedThreadKey(threadRef);
  const quoteKey = quoteRequest?.key ?? null;
  const pending = useSyncExternalStore(subscribeThreadMessageJump, () => pendingJumpOf(threadKey));
  // The highlight outlives the request, until something else is shown or the thread is left.
  const [shown, setShown] = useState<{
    readonly jump: ThreadMessageJump;
    readonly quoteKey: string | null;
  } | null>(null);
  if (pending !== null) {
    if (shown?.jump !== pending) setShown({ jump: pending, quoteKey });
  } else if (shown && (shown.jump.threadKey !== threadKey || shown.quoteKey !== quoteKey)) {
    setShown(null);
  }
  const jump = shown?.jump.threadKey === threadKey ? shown.jump : null;
  const request =
    jump === null
      ? quoteRequest
      : {
          key: `jump:${jump.at}`,
          citation: {
            environmentId: threadRef.environmentId,
            threadId: threadRef.threadId,
            messageId: jump.messageId,
          },
          about: jump.about,
          known: jump.known,
        };
  const history = useCitedHistory(request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the request out of the store once this timeline has it
  useEffect(() => {
    if (jump !== null) finishThreadMessageJump(threadKey);
  }, [jump, threadKey]);
  const missed = jump !== null && history._tag === "failed" ? jump : null;
  const isGone = history._tag === "failed" && history.why !== "load";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells whoever asked that paging the history did not find the message
  useEffect(() => {
    if (missed === null) return;
    if (missed.onMissing) missed.onMissing();
    else void reportMissedMessage(missed.known !== undefined, isGone);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per jump, whatever renders since
  }, [missed]);
  return { request, history };
}
