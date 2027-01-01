import {
  goesBackAsFar,
  isMessageItem,
  messageOpeningOf,
  openingFromRow,
  subscribeMessageOpenings,
} from "@t3tools/client-runtime/message-openings";
import type { LegendListRef } from "@legendapp/list/react";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";

import { readTimelinePlace, type TimelinePlace } from "./timelinePlace";
import type { AssistantCitationRequest } from "./AssistantCitationSource";

type Rows = ReadonlyArray<OrchestrationV2ProjectedTurnItem>;

/**
 * What the device keeps of the message a chat was opened for, while the chat's own rows do not have
 * it. Null once they do, and when nothing is known of the message.
 */
export function useOpenedRows(
  request: AssistantCitationRequest | null,
  rows: Rows,
  /** All that has loaded, also what a conversation leaves out. */
  loaded: Rows,
  /** Asks for the page before all of that, and settles once that has an outcome. */
  loadEarlier: () => Promise<unknown>,
  listRef: RefObject<LegendListRef | null>,
): {
  readonly rows: Rows | null;
  /** Where the reader left the rows on screen when the chat took over. */
  readonly place: TimelinePlace | null;
  readonly letGo: () => void;
} {
  const kept = useSyncExternalStore(subscribeMessageOpenings, () =>
    request === null ? undefined : messageOpeningOf(request.citation, request.citation.messageId),
  );
  const [takenOver, setTakenOver] = useState<string | null>(null);
  // The page around the message can start later than what is on screen. The one before it, which the
  // chat would ask for next, then comes first.
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const isLoaded =
    request !== null && rows.some(({ item }) => isMessageItem(item, request.citation.messageId));
  // Its rows would shift under a reader who is scrolling, so the chat waits until they pause.
  const isMoving = useIsScrolling(listRef, request !== null && takenOver !== request.key);
  const isShort =
    isLoaded &&
    takenOver !== request.key &&
    askedFor !== request.key &&
    kept !== undefined &&
    !goesBackAsFar(loaded, kept);
  const asksFor = isShort ? request.key : null;
  const askEarlier = useEffectEvent(loadEarlier);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for earlier messages once those around the opened one have arrived
  useEffect(() => {
    if (asksFor === null) return;
    let isCurrent = true;
    void askEarlier().then(() => {
      // Whatever came of it, the chat does not wait any longer.
      if (isCurrent) setAskedFor(asksFor);
    });
    return () => {
      isCurrent = false;
    };
  }, [asksFor]);
  // Later the chat can drop rows again, and then it is no longer about this message.
  const takesOver =
    isLoaded && !isShort && !isMoving && takenOver !== request.key ? request.key : null;
  const [place, setPlace] = useState<TimelinePlace | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- what is on screen has to be measured before the render that replaces it
  useLayoutEffect(() => {
    if (takesOver === null) return;
    setPlace(readTimelinePlace(listRef.current));
    setTakenOver(takesOver);
  }, [takesOver, listRef]);
  // Who goes to the end of the chat is done with the message, and must not miss what is new there.
  const [leftFor, setLeftFor] = useState<string | null>(null);
  const isLeft = request !== null && leftFor === request.key && rows.length > 0;
  const isWaiting = request !== null && !isLeft && takenOver !== request.key;
  const known = request?.known;
  const threadId = request?.citation.threadId;
  const alone = known && threadId ? openingFromRow(threadId, known).rows : null;
  return {
    rows: isWaiting ? (kept?.rows ?? alone) : null,
    place: takenOver !== null && takenOver === request?.key ? place : null,
    letGo: () => setLeftFor(request?.key ?? null),
  };
}

/** Longer than between two events of one gesture, its momentum included. */
const PAUSE_MS = 120;

/** Whether the list is on the move, as long as somebody has to know. */
function useIsScrolling(listRef: RefObject<LegendListRef | null>, isWatched: boolean): boolean {
  const view = useOwnerWindow();
  const [isMoving, setIsMoving] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the native scrolling of a list that can mount later
  useEffect(() => {
    if (!isWatched) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = (event: Event) => {
      if (event.target !== listRef.current?.getScrollableNode()) return;
      setIsMoving(true);
      clearTimeout(timer);
      timer = setTimeout(() => setIsMoving(false), PAUSE_MS);
    };
    // Scroll events do not bubble.
    view.document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      view.document.removeEventListener("scroll", onScroll, { capture: true });
      clearTimeout(timer);
      setIsMoving(false);
    };
  }, [isWatched, listRef, view]);
  return isMoving;
}
