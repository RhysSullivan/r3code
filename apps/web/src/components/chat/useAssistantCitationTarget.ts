import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { MESSAGE_JUMP_HIDDEN_MS } from "@t3tools/client-runtime/thread-message-jump";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { isInSideChatPane } from "../../lib/sideChatPane";
import type { AssistantCitationRequest, AssistantCitationTarget } from "./AssistantCitationSource";
import type { CitationPhase } from "./citationProcedure";
import type { TimelineViewport } from "./timelineViewport";

/** One activation of a citation; virtual row remounts and listeners share it. */
interface CitationNavigation {
  readonly target: AssistantCitationTarget;
  /** Takes over from the live follow for this activation. */
  readonly activate: () => void;
  /** Stops this activation for good once another one (or none) replaces it. */
  readonly retire: () => void;
  /** Scrolls in the viewport of the chat it is shown in. */
  readonly attach: (viewport: TimelineViewport) => void;
  /** The reader moved on: it keeps its highlight, but no longer its place. */
  readonly release: () => void;
  /** Whether the chat has yet to load around it. */
  readonly setAlone: (alone: boolean) => void;
  /** Drops this activation, with its highlight. False when it was dropped before. */
  readonly dismiss: () => boolean;
}

interface CitationSettlement {
  /** Per activation, not per key: Back/Forward can restore an earlier key. */
  readonly target: AssistantCitationTarget;
  /** Dismissed citations also drop their highlight; completed ones keep it. */
  readonly dismissed: boolean;
}

export function useAssistantCitationTarget({
  request,
  phase,
  chatKey,
  viewport,
  listRef,
  onManualNavigation,
  onLeaveForEnd,
}: {
  request: AssistantCitationRequest | null;
  phase: CitationPhase | null;
  /** The chat the timeline shows. */
  chatKey: string;
  viewport: TimelineViewport | null;
  listRef: RefObject<LegendListRef | null>;
  onManualNavigation: () => void;
  /** The user went on to the end of the chat. */
  onLeaveForEnd?: (() => void) | undefined;
}) {
  const view = useOwnerWindow();
  const [settlement, setSettlement] = useState<CitationSettlement | null>(null);
  const [released, setReleased] = useState<AssistantCitationTarget | null>(null);
  const [hiddenFor, setHiddenFor] = useState<AssistantCitationTarget | null>(null);
  const [listLoaded, setListLoaded] = useState(false);
  const onListLoad = () => setListLoaded(true);

  // Rows and listeners mutate the activation, so it lives as long as its
  // request; a target belongs to one request, so returning to an earlier key
  // never reuses it.
  const [navigation, setNavigation] = useState<CitationNavigation | null>(null);
  let current = navigation;
  if ((request?.key ?? null) !== (navigation?.target.key ?? null)) {
    current = request ? createCitationNavigation(request) : null;
    setNavigation(current);
  }
  function createCitationNavigation(next: AssistantCitationRequest): CitationNavigation {
    let done = false;
    const activationRef: AssistantCitationTarget["activationRef"] = {
      current: {
        scrolled: false,
        dismissed: false,
        released: false,
        faded: false,
        alone: next.isAlone === true,
      },
    };
    const target: AssistantCitationTarget = {
      ...next,
      activationRef,
      onMove: () => setHiddenFor(target),
      onComplete: () => {
        done = true;
        // The thread-open follow can run after the scroll started.
        onManualNavigation();
        setSettlement({ target, dismissed: false });
      },
    };
    return {
      target,
      activate: () => {
        // The follow must yield before the citation row starts scrolling.
        if (!done) onManualNavigation();
      },
      retire: () => {
        activationRef.current.dismissed = true;
      },
      attach: (viewport) => {
        activationRef.current.holdScroll = viewport.holdProgrammaticScroll;
      },
      setAlone: (alone) => {
        activationRef.current.alone = alone;
      },
      release: () => {
        activationRef.current.released = true;
        setReleased(target);
      },
      dismiss: () => {
        const activation = activationRef.current;
        if (activation.dismissed) return false;
        activation.dismissed = true;
        if (!activation.scrolled && !done) onManualNavigation();
        done = true;
        setSettlement({ target, dismissed: true });
        return true;
      },
    };
  }

  // Retiring is one-way, so it runs when the activation is replaced rather than
  // in a cleanup: StrictMode and <Activity> replay cleanups on a live activation.
  // Unmounting needs no retire; the rows observing it unmount with the list.
  const activatedRef = useRef<CitationNavigation | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retires the replaced citation scroll and activates the new one, releasing the timeline follow
  useEffect(() => {
    if (activatedRef.current === current) return;
    activatedRef.current?.retire();
    activatedRef.current = current;
    current?.activate();
  }, [current]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the activation's own scrolls from reading as the user's in the viewport this commit shows
  useEffect(() => {
    if (current === null || viewport === null) return;
    current.attach(viewport);
  }, [current, viewport]);
  const isAlone = request?.isAlone === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the rows, before they measure themselves again, that the chat has come in around the message
  useLayoutEffect(() => {
    current?.setAlone(isAlone);
  }, [current, isAlone]);
  const settled = current !== null && settlement?.target === current.target ? settlement : null;
  const phaseFailed = phase?._tag === "failed";
  const canDismiss = !phaseFailed && settled?.dismissed !== true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape drops the citation, also before the viewport mounts
  useEffect(() => {
    if (!canDismiss || current === null) return;
    const doc = view.document;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      // Find in Thread closes on window bubble after this document listener.
      if (!event.defaultPrevented) {
        const inSideChat = isInSideChatPane(event.target);
        const findBars = doc.querySelectorAll("[data-thread-find-bar]");
        if (Array.from(findBars).some((bar) => isInSideChatPane(bar) === inSideChat)) return;
      }
      const bareEscape = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (current.dismiss() && bareEscape) event.preventDefault();
    };
    doc.addEventListener("keydown", onKeyDown);
    return () => doc.removeEventListener("keydown", onKeyDown);
  }, [canDismiss, current, view]);

  const positioning = current !== null && !phaseFailed && settled === null;
  const holding = current !== null && settled?.dismissed === false && released !== current.target;
  const cancelScroll = useEffectEvent(() => listRef.current?.cancelScroll());
  const leaveForEnd = useEffectEvent(() => onLeaveForEnd?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the reader's own navigation ends the hold on the message it landed on
  useEffect(() => {
    if (!holding || current === null || viewport === null) return;
    return viewport.subscribe((navigation) => {
      current.release();
      // The list can put off a scroll for some frames, and one of ours must not follow the reader's.
      cancelScroll();
      if (navigation.source === "command" && !navigation.releasesFollow) leaveForEnd();
    });
  }, [current, holding, viewport]);

  // A message can take as long as the connection does. The chat shows meanwhile, and goes to the
  // message once it is there, unless the reader has moved on by themselves.
  const [waitedFor, setWaitedFor] = useState<AssistantCitationTarget | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a message that still loads must not keep the chat hidden
  useEffect(() => {
    if (!positioning || current === null) return;
    const timer = setTimeout(() => setWaitedFor(current.target), MESSAGE_JUMP_HIDDEN_MS);
    return () => clearTimeout(timer);
  }, [current, positioning]);
  const waitsInView = positioning && current !== null && waitedFor === current.target;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the reader's own navigation ends the wait for a message that still loads
  useEffect(() => {
    if (!waitsInView || current === null || viewport === null) return;
    return viewport.subscribe((navigation) => {
      if (navigation.source === "pointer" && !navigation.onScrollbar) return;
      current.dismiss();
    });
  }, [current, waitsInView, viewport]);

  // The first thing the user sees of a chat is the message, not whatever part was there before it.
  // Nor does it see the chat pass by on the way to one further up.
  const [shownChat, setShownChat] = useState<string | null>(null);
  const target = current?.target ?? null;
  const waits =
    positioning &&
    !waitsInView &&
    (hiddenFor === target || shownChat !== chatKey || (phase !== null && phase._tag !== "ready"));
  if (waits && hiddenFor !== target) setHiddenFor(target);
  if (!positioning && shownChat !== chatKey) setShownChat(chatKey);

  const ready = target !== null && phase?._tag === "ready" && listLoaded;
  return {
    target: ready && settled?.dismissed !== true ? target : null,
    positioning,
    /** It landed, and the user has not moved since. */
    holding,
    /** The chat is not to be seen yet. */
    hidden: waits,
    /** The chat was opened for a message that is not there, or not yet. */
    lost:
      hiddenFor !== null &&
      hiddenFor === target &&
      (phaseFailed || settled?.dismissed === true || (waitsInView && phase?._tag !== "ready")),
    onListLoad,
    alwaysRender:
      ready && (positioning || holding) && phase?._tag === "ready"
        ? { keys: [phase.rowId] }
        : undefined,
  };
}
