import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  goesBackAsFar,
  isMessageItem,
  messageOpeningOf,
  subscribeMessageOpenings,
} from "@t3tools/client-runtime/message-openings";
import {
  createMessageHistoryAtom,
  type MessageHistory,
} from "@t3tools/client-runtime/state/message-history";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  finishThreadMessageJump,
  keepThreadMessageJump,
  MESSAGE_JUMP_HIDDEN_MS,
  pendingJumpOf,
  requestThreadMessageJump,
  subscribeThreadMessageJump,
  type ThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import { openedMessagePage } from "@t3tools/client-runtime/thread-viewport";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads.ts";

const historyOf = createMessageHistoryAtom({
  details: environmentThreadDetails,
  loadEarlierHistory: threadEnvironment.loadEarlierHistory,
});
const none = Atom.make<MessageHistory>({ _tag: "loading" });

export function useChatOpening(
  ref: ScopedThreadRef,
  live: readonly OrchestrationV2ProjectedTurnItem[],
  focused: boolean,
  moving: boolean,
) {
  const key = scopedThreadKey(ref);
  const pending = useSyncExternalStore(subscribeThreadMessageJump, () =>
    focused ? pendingJumpOf(key) : null,
  );
  const [last, setLast] = useState(pending);
  if (pending && pending !== last) setLast(pending);
  const jump = pending ?? last;
  const [owned, setOwned] = useState<ThreadMessageJump | null>(null);
  const [left, setLeft] = useState<ThreadMessageJump | null>(null);
  const [abandoned, setAbandoned] = useState<ThreadMessageJump | null>(null);
  const [askedFor, setAskedFor] = useState<ThreadMessageJump | null>(null);
  const [waited, setWaited] = useState<ThreadMessageJump | null>(null);
  const [failure, setFailure] = useState<{ jump: ThreadMessageJump; gone: boolean } | null>(null);
  const kept = useSyncExternalStore(subscribeMessageOpenings, () =>
    jump ? messageOpeningOf(ref, jump.messageId) : undefined,
  );
  const loaded = jump !== null && live.some(({ item }) => isMessageItem(item, jump.messageId));
  const page = openedMessagePage({
    threadId: ref.threadId,
    jump,
    pendingJump: pending,
    kept,
    isOwned: owned === jump,
    isLeft: left === jump && live.length > 0,
    isLoaded: loaded,
    isEnough: kept === undefined || goesBackAsFar(live, kept),
    isMoving: moving,
    showsOwnRows: true,
    askedFor,
  });
  const { asksFor, takesOver } = page;
  // Ask for the previous page once if the live page omits rows the user can already see.
  useEffect(() => {
    if (!asksFor) return;
    let active = true;
    void runAtomCommand(appAtomRegistry, threadEnvironment.loadEarlierHistory, {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId },
    }).then(() => {
      if (active) setAskedFor(asksFor);
    });
    return () => {
      active = false;
    };
  }, [asksFor, ref]);
  // The native list holds the same row across this replacement.
  if (takesOver) setOwned(takesOver);
  const history = useAtomValue(
    jump && focused && !loaded && left !== jump && (pending || page.rows)
      ? historyOf({
          ...ref,
          key: `jump:${jump.at}`,
          messageId: jump.messageId,
          anyAuthor: true,
          sentAt: jump.known?.at,
        })
      : none,
  );
  useEffect(() => {
    if (!pending) return;
    keepThreadMessageJump(pending);
    const timer = setTimeout(() => setWaited(pending), MESSAGE_JUMP_HIDDEN_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  const miss = useCallback(
    (target: ThreadMessageJump, gone: boolean) => {
      const current = pendingJumpOf(key);
      if (current && current !== target) return;
      if (current === target) finishThreadMessageJump(key);
      if (target.onMissing) target.onMissing();
      else setFailure({ jump: target, gone });
    },
    [key],
  );
  const reportFailure = useEffectEvent(miss);
  useEffect(() => {
    if (!jump || jump === abandoned || history._tag !== "failed") return;
    // oxlint-disable-next-line react/set-state-in-effect -- settle the external jump and retain its explanation after the request is gone
    reportFailure(jump, history.why !== "load");
  }, [jump, history, abandoned]);
  const failed = failure?.jump === jump ? failure : null;
  useEffect(() => {
    if (!failed) return;
    const timer = setTimeout(() => setFailure(null), 6000);
    return () => clearTimeout(timer);
  }, [failed]);
  return {
    pending,
    retained: page.rows,
    failed,
    waiting: pending !== null && waited !== pending && !page.rows && !loaded,
    miss,
    retry: () => {
      if (!failed) return;
      const { about, known, onMissing, view, isFallback } = failed.jump;
      setFailure(null);
      requestThreadMessageJump(key, failed.jump.messageId, {
        about,
        known,
        onMissing,
        view,
        isFallback,
      });
    },
    leave: (end: boolean) => {
      if (pending && pendingJumpOf(key) === pending) finishThreadMessageJump(key);
      setAbandoned(jump);
      if (end) setLeft(jump);
      setFailure(null);
    },
  };
}
