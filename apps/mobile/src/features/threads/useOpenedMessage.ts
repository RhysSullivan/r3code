import { openedMessagePage } from "@t3tools/client-runtime/thread-viewport";
import {
  goesBackAsFar,
  isMessageItem,
  messageOpeningOf,
  subscribeMessageOpenings,
} from "@t3tools/client-runtime/message-openings";
import type { ThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent, useLayoutEffect, useState, useSyncExternalStore } from "react";

import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQuietVisibleTurnItemsValue } from "../../state/use-thread-detail";

const hasAnyRow = (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) => rows.length > 0;

/**
 * The message a thread was opened at, and what the device knows of it for as long as the thread
 * itself does not have it. That needs neither the thread nor the server.
 */
export function useOpenedMessage(
  input: ScopedThreadRef & {
    readonly pendingJump: ThreadMessageJump | null;
    /** The thread whose rows show, once it may load. */
    readonly loadedRef: ScopedThreadRef | null;
    /** False where another list than the thread's own shows. */
    readonly showsOwnRows: boolean;
    /** The thread's rows would shift under a user who is scrolling, so they wait for a pause. */
    readonly isMoving: boolean;
    /** Right before the thread's own rows take over from what was kept. */
    readonly onTakeOver: () => void;
  },
) {
  const { environmentId, threadId, pendingJump, loadedRef, showsOwnRows, isMoving } = input;
  const [jump, setJump] = useState(pendingJump);
  if (pendingJump !== null && pendingJump !== jump) setJump(pendingJump);
  const messageId = jump?.messageId ?? null;
  const hasMessage = (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) =>
    messageId !== null && rows.some(({ item }) => isMessageItem(item, messageId));
  const isLoaded = useQuietVisibleTurnItemsValue(messageId === null ? null : loadedRef, hasMessage);
  // Who goes to the end of the thread is done with the message, and must not miss what is new there.
  const [left, setLeft] = useState<ThreadMessageJump | null>(null);
  const hasRows = useQuietVisibleTurnItemsValue(messageId === null ? null : loadedRef, hasAnyRow);
  const isLeft = jump !== null && left === jump && hasRows;
  // Once they show, the thread's own rows stay, even if it drops some of them again later.
  const [owned, setOwned] = useState<ThreadMessageJump | null>(null);
  const isOwned = jump !== null && owned === jump;
  if (isLoaded && pendingJump !== null && !isOwned) setOwned(jump);
  const kept = useSyncExternalStore(subscribeMessageOpenings, () =>
    messageId === null ? undefined : messageOpeningOf({ environmentId, threadId }, messageId),
  );
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load what came before a message",
    reportFailure: false,
  });
  // The page around the message can start later than what is on screen. The one before it, which the
  // thread would ask for next, then comes first.
  const [askedFor, setAskedFor] = useState<ThreadMessageJump | null>(null);
  const isEnough = useQuietVisibleTurnItemsValue(
    messageId === null ? null : loadedRef,
    (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) =>
      kept === undefined || goesBackAsFar(rows, kept),
  );
  const {
    asksFor,
    takesOver,
    jump: opening,
    rows,
  } = openedMessagePage({
    threadId,
    jump,
    pendingJump,
    kept,
    isOwned,
    isLeft,
    isLoaded,
    isEnough,
    isMoving,
    showsOwnRows,
    askedFor,
  });
  const askEarlier = useEffectEvent(() => loadEarlier({ environmentId, input: { threadId } }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for earlier messages once those around the opened one have arrived
  useEffect(() => {
    if (asksFor === null) return;
    let isCurrent = true;
    void askEarlier().then(() => {
      // Whatever came of it, the thread does not wait any longer.
      if (isCurrent) setAskedFor(asksFor);
    });
    return () => {
      isCurrent = false;
    };
  }, [asksFor]);
  const takeOver = useEffectEvent(input.onTakeOver);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native list notes what is on screen before the render that replaces it
  useLayoutEffect(() => {
    if (takesOver === null) return;
    takeOver();
    // oxlint-disable-next-line react/set-state-in-effect -- see above
    setOwned(takesOver);
  }, [takesOver]);
  return { jump: opening, isLoaded, letGo: () => setLeft(jump), rows };
}
