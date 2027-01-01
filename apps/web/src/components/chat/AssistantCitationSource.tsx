import type { LegendListRef } from "@legendapp/list/react";
import type { OpenedMessage } from "@t3tools/client-runtime/message-openings";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type MessageSubject, passageAbout, plainMarkdown } from "@t3tools/shared/messageSubject";
import { type M, useMessages, msg } from "gt-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  resolveAssistantCitationRange,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { toastManager } from "../ui/toast";
import { observeResize } from "~/lib/observeResize";
import { MESSAGE_JUMP_REST } from "@t3tools/client-runtime/thread-message-jump";
import { shiftTimeline, timelineShift } from "./timelinePlace";

/** The chat fades out under its header. */

const CITATION_PULSE_DURATION_MS = 650;
const CITATION_HIGHLIGHT_HOLD_MS = 1900;
const CITATION_HIGHLIGHT_FADE_MS = 450;
const CITATION_HIGHLIGHT_TOTAL_MS =
  1.5 * CITATION_PULSE_DURATION_MS + CITATION_HIGHLIGHT_HOLD_MS + CITATION_HIGHLIGHT_FADE_MS;
const CITATION_HIGHLIGHT_OPACITY = "--assistant-citation-highlight-opacity";
const CITATION_HIGHLIGHT_PEAK = 1;
const NO_TINT = { backgroundColor: "transparent", boxShadow: "0 0 0 0.625rem transparent" };
const TINT = "color-mix(in srgb, var(--primary) 16%, transparent)";
const MESSAGE_TINT = { backgroundColor: TINT, boxShadow: `0 0 0 0.625rem ${TINT}` };
const BUBBLE_RING = {
  boxShadow: "0 0 0 0.1875rem color-mix(in srgb, var(--primary) 55%, transparent)",
};
const NO_RING = { boxShadow: "0 0 0 0.1875rem transparent" };
const COMMENT_HIGHLIGHT_NAME = "t3-assistant-citation-comment";
/** On the quoted message, not an ancestor: its `::highlight` rule restyles everything under it. */
const COMMENT_HIGHLIGHT_MARKER = "data-citation-comment-highlights";

export function observeAssistantCitationCommentSource({
  anchor,
  anchorName,
  citation,
  onUnavailable,
}: {
  anchor: AssistantCitationSourceAnchor;
  anchorName: string;
  citation: AssistantCitation;
  onUnavailable: () => void;
}): () => void {
  const { source, viewport } = anchor;
  const range = "frame" in anchor.range ? null : anchor.range;
  const view = source.ownerDocument.defaultView;
  const registry = view?.CSS?.highlights;
  let highlight: Highlight | null = null;
  let stopped = false;
  const observer = new MutationObserver((records) => {
    if (stopped) return;
    const sourceChanged = records.some((record) => source.contains(record.target));
    validate(sourceChanged);
  });
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    // Another citation of this message may have opened its comment box since.
    if (source.style.getPropertyValue("anchor-name") === anchorName) {
      source.style.removeProperty("anchor-name");
    }
    if (!highlight || !range) return;
    highlight.delete(range);
    // Another comment box can still be open on this message.
    if (![...highlight].some((other) => source.contains(other.startContainer))) {
      source.removeAttribute(COMMENT_HIGHLIGHT_MARKER);
    }
    if (highlight.size === 0 && registry?.get(COMMENT_HIGHLIGHT_NAME) === highlight) {
      registry.delete(COMMENT_HIGHLIGHT_NAME);
    }
  };
  const unavailable = () => {
    if (stopped) return;
    dispose();
    onUnavailable();
  };
  const validate = (sourceChanged: boolean): boolean => {
    if (!source.isConnected || !viewport.contains(source)) {
      unavailable();
      return false;
    }
    if (!range) return true;
    if (
      sourceChanged ||
      range.collapsed ||
      !source.contains(range.startContainer) ||
      !source.contains(range.endContainer)
    ) {
      const repaired = resolveAssistantCitationRange(source, citation);
      if (!repaired) {
        unavailable();
        return false;
      }
      range.setStart(repaired.startContainer, repaired.startOffset);
      range.setEnd(repaired.endContainer, repaired.endOffset);
      // Closing another comment while this range was out of place can have removed it.
      if (highlight) source.toggleAttribute(COMMENT_HIGHLIGHT_MARKER, true);
    }
    return true;
  };

  if (!validate(false)) return dispose;
  source.style.setProperty("anchor-name", anchorName);
  if (range && view?.Highlight && registry) {
    const existing = registry.get(COMMENT_HIGHLIGHT_NAME);
    highlight = existing ?? new view.Highlight();
    highlight.add(range);
    if (!existing) registry.set(COMMENT_HIGHLIGHT_NAME, highlight);
    source.setAttribute(COMMENT_HIGHLIGHT_MARKER, "");
  }
  observer.observe(viewport, { childList: true, subtree: true, characterData: true });
  return dispose;
}

export interface AssistantCitationRequest {
  /** A quote, or a message to show as a whole, whoever wrote it. */
  citation: AssistantCitation | Pick<AssistantCitation, "environmentId" | "threadId" | "messageId">;
  /** With a whole message: what to show it at, where it is about more. */
  about?: MessageSubject | undefined;
  /** What to show of the message until the chat has it. */
  known?: OpenedMessage | undefined;
  /** Only what is known of it shows yet, so no rows around it can still move it. */
  isAlone?: boolean | undefined;
  key: string;
}

/** Navigation owns activation state across virtual row remounts. */
export interface AssistantCitationTarget extends AssistantCitationRequest {
  activationRef: RefObject<{
    scrolled: boolean;
    dismissed: boolean;
    /** The user moved on, so later growth of the chat no longer moves it back. */
    released: boolean;
    /** The highlight has had its time. */
    faded: boolean;
    /** Only what the device knows of the message shows: the chat around it has yet to load. */
    alone: boolean;
    /**
     * The scroll position at which the message is where it is read, as of the last look, less what
     * the chat was shifted by until then.
     */
    restsAt?: number;
    /** A short message near the end may have landed below the preferred line. */
    landedTop?: number;
    /** Keeps our own scrolling from being taken for the user's. Returns the release. */
    holdScroll?: () => () => void;
    pulse?: { startedAt: number; reducedMotion: boolean };
  }>;
  /** The chat is about to move, which takes a few frames until its rows are measured. */
  onMove: () => void;
  onComplete: () => void;
}

/** The part of a message on screen that is about this, if it is about more. */
function passageRange(root: HTMLElement, about: MessageSubject) {
  // Each block of the message is a line of its own here, as in what the captain wrote.
  const lines = [...root.querySelectorAll<HTMLElement>("p, li, h1, h2, h3, h4")]
    .filter((element) => element.querySelector("p, li") === null)
    .map((element) => ({ element, text: plainMarkdown(element.textContent ?? "").trim() }));
  const passage = passageAbout(lines.map(({ text }) => text).join("\n"), about);
  const found = passage === null ? undefined : lines.find(({ text }) => text === passage);
  if (found === undefined) return null;
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(found.element);
  return range;
}

function observeAssistantCitationSource(
  {
    root,
    itemKey,
    request,
    list,
    textInFrame,
  }: {
    root: HTMLElement;
    itemKey: string;
    request: AssistantCitationTarget;
    list: LegendListRef;
    textInFrame: boolean;
  },
  m: M,
) {
  const activation = request.activationRef.current;
  if (activation.dismissed) return;
  const scrollNode = list.getScrollableNode();
  if (!(scrollNode instanceof HTMLElement)) return;
  const content = scrollNode.firstElementChild;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // The window that shows the quote paints it: a thread pop-out has its own highlight registry.
  const view = root.ownerDocument.defaultView;
  const registry = view?.CSS?.highlights;
  let highlighted: Highlight | null = null;
  let ownedRange: Range | null = null;
  let selected: { range: Range; snapshot: Range } | null = null;
  let frame: number | null = null;
  let aligned = 0;
  let stopped = false;
  let pulseAnimation: Animation | null = null;
  let canReplaceSelection = !activation.scrolled;
  // Null shows the whole message, which is tinted instead of marked like a selection.
  const quote = "text" in request.citation ? request.citation : null;
  const ownsSelection = (selection: Selection | null) =>
    selected !== null &&
    selection?.rangeCount === 1 &&
    selection.getRangeAt(0) === selected.range &&
    selected.range.startContainer === selected.snapshot.startContainer &&
    selected.range.startOffset === selected.snapshot.startOffset &&
    selected.range.endContainer === selected.snapshot.endContainer &&
    selected.range.endOffset === selected.snapshot.endOffset;
  const clear = () => {
    if (highlighted && registry?.get("t3-assistant-citation") === highlighted) {
      registry.delete("t3-assistant-citation");
    }
    highlighted = null;
    ownedRange = null;
    const selection = selected ? root.ownerDocument.getSelection() : null;
    if (selected && ownsSelection(selection)) selection?.removeRange(selected.range);
    selected = null;
    delete root.dataset.citationHighlighted;
  };
  const finishHighlight = () => {
    if (stopped) return;
    activation.faded = true;
    clear();
    if (activation.released) dispose();
  };
  const readTarget = () => {
    const range =
      quote !== null
        ? resolveAssistantCitationRange(root, quote)
        : request.about === undefined
          ? null
          : passageRange(root, request.about);
    return { range, rect: (range ?? root).getBoundingClientRect() };
  };
  /** Puts the message where it is read, at once. True if it already was. */
  const align = ({ rect }: ReturnType<typeof readTarget>) => {
    // New rows below a clamped target must not lift it. When the message itself grows,
    // move only enough to keep its beginning and as much as fits on screen.
    const rest = Math.max(
      MESSAGE_JUMP_REST,
      Math.min(activation.landedTop ?? MESSAGE_JUMP_REST, scrollNode.clientHeight - rect.height),
    );
    const by = rect.top - scrollNode.getBoundingClientRect().top - rest;
    const offset = Math.max(
      0,
      Math.min(scrollNode.scrollHeight - scrollNode.clientHeight, scrollNode.scrollTop + by),
    );
    if (activation.scrolled) {
      // The browser scrolls without waiting for us, so the reader can be on the move before any
      // event says so. Only what the chat itself shifted is made up for, never the difference to
      // where the message was on screen, which can be theirs.
      const rests = offset - timelineShift(scrollNode);
      const shift = rests - (activation.restsAt ?? rests);
      activation.restsAt ??= rests;
      if (Math.abs(shift) < 1) return true;
      const release = activation.holdScroll?.();
      shiftTimeline(scrollNode, shift);
      activation.restsAt = offset - timelineShift(scrollNode);
      if (release) requestAnimationFrame(release);
      return false;
    }
    if (Math.abs(offset - scrollNode.scrollTop) <= 1) return true;
    const release = activation.holdScroll?.();
    void list.scrollToOffset({ offset, animated: false }).then(release, release);
    return false;
  };
  /** Pictures load and rows measure in after it landed; none of that may carry it away. */
  const keepInPlace = () => {
    if (activation.released && activation.faded) dispose();
    if (stopped || !activation.scrolled || activation.released || !root.isConnected) return;
    const place = readTarget();
    if (place.rect.height > 0) align(place);
  };
  const highlight = () => {
    frame = null;
    if (activation.released && activation.faded) {
      dispose();
      return;
    }
    if (stopped || activation.dismissed || !root.isConnected || !scrollNode.contains(root)) {
      clear();
      return;
    }
    if (
      activation.pulse &&
      !activation.faded &&
      performance.now() - activation.pulse.startedAt >= CITATION_HIGHLIGHT_TOTAL_MS
    ) {
      finishHighlight();
      if (stopped) return;
    }
    const state = list.getState();
    const index = state.indexByKey(itemKey);
    if (index === undefined || !(state.sizeAtIndex(index) > 0)) return;
    const place = readTarget();
    const { range, rect } = place;
    if (rect.height <= 0 || scrollNode.clientHeight <= 0) {
      clear();
      return;
    }
    if (!activation.scrolled) {
      // Rows it brings into view measure in and can move it again, so it has to hold for a frame.
      aligned = align(place) ? aligned + 1 : 0;
      if (aligned === 0) request.onMove();
      if (aligned < (activation.alone ? 1 : 2)) {
        schedule();
        return;
      }
      activation.scrolled = true;
      activation.landedTop = rect.top - scrollNode.getBoundingClientRect().top;
      activation.restsAt = scrollNode.scrollTop - timelineShift(scrollNode);
      request.onComplete();
      // Screen readers follow focus, not scroll; leave someone already typing alone.
      const active = root.ownerDocument.activeElement;
      if (
        !(active instanceof HTMLElement) ||
        !(active.isContentEditable || active.matches("input, textarea, select"))
      ) {
        root.focus({ preventScroll: true });
      }
      if (quote !== null && !range && !textInFrame) {
        toastManager.add({
          type: "warning",
          title: m(msg("The quoted text has changed")),
          description: m(msg("Showing the source response. The saved quote is unchanged.")),
        });
      }
    }
    if (activation.faded) return;
    if (!range) {
      if (quote !== null) {
        finishHighlight();
        return;
      }
      root.dataset.citationHighlighted = "true";
    } else if (view?.Highlight && registry) {
      highlighted = new view.Highlight(range);
      registry.set("t3-assistant-citation", highlighted);
      ownedRange = range;
      root.dataset.citationHighlighted = "true";
    } else {
      const selection = root.ownerDocument.getSelection();
      if (selection && (canReplaceSelection || ownsSelection(selection))) {
        selection.removeAllRanges();
        selection.addRange(range);
        selected = { range: selection.getRangeAt(0), snapshot: range.cloneRange() };
        canReplaceSelection = false;
        ownedRange = range;
        root.dataset.citationHighlighted = "true";
      } else {
        finishHighlight();
        return;
      }
    }
    if (!pulseAnimation) {
      const pulse = (activation.pulse ??= {
        startedAt: performance.now(),
        reducedMotion,
      });
      const at = (milliseconds: number) => milliseconds / CITATION_HIGHLIGHT_TOTAL_MS;
      const holdEnd = at(CITATION_HIGHLIGHT_TOTAL_MS - CITATION_HIGHLIGHT_FADE_MS);
      // The user's words are in a bubble, which keeps its own background.
      const bubble =
        quote === null && range === null ? root.querySelector("[data-message-bubble]") : null;
      const [none, tint] = bubble === null ? [NO_TINT, MESSAGE_TINT] : [NO_RING, BUBBLE_RING];
      pulseAnimation = (bubble ?? root).animate(
        quote === null && range === null
          ? [none, { offset: 0.2, ...tint }, { offset: 0.6, ...tint }, none]
          : pulse.reducedMotion
            ? [
                { offset: 0, [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK },
                { offset: holdEnd, [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK },
                { offset: 1, [CITATION_HIGHLIGHT_OPACITY]: 0 },
              ]
            : [
                { offset: 0, [CITATION_HIGHLIGHT_OPACITY]: 0 },
                {
                  offset: at(CITATION_PULSE_DURATION_MS * 0.5),
                  [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK,
                },
                { offset: at(CITATION_PULSE_DURATION_MS), [CITATION_HIGHLIGHT_OPACITY]: 0 },
                {
                  offset: at(CITATION_PULSE_DURATION_MS * 1.5),
                  [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK,
                },
                { offset: holdEnd, [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK },
                { offset: 1, [CITATION_HIGHLIGHT_OPACITY]: 0 },
              ],
        { duration: CITATION_HIGHLIGHT_TOTAL_MS, easing: "ease-in-out" },
      );
      pulseAnimation.id = "t3-assistant-citation-pulse";
      pulseAnimation.currentTime = Math.max(0, performance.now() - pulse.startedAt);
      void pulseAnimation.finished.then(finishHighlight, () => {});
    }
  };
  const schedule = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(highlight);
  };
  const observer = new MutationObserver((records) => {
    const rangeMoved =
      ownedRange !== null &&
      (ownedRange.collapsed ||
        !root.contains(ownedRange.startContainer) ||
        !root.contains(ownedRange.endContainer));
    if (rangeMoved) {
      canReplaceSelection ||= selected !== null && ownsSelection(root.ownerDocument.getSelection());
      clear();
    }
    if (
      rangeMoved ||
      records.some(
        (record) =>
          root.contains(record.target) ||
          [...record.addedNodes, ...record.removedNodes].some((node) => node.contains(root)),
      )
    ) {
      schedule();
    }
  });
  observer.observe(scrollNode, { childList: true, characterData: true, subtree: true });
  const stopObservingResize = observeResize(
    [root, scrollNode, ...(content ? [content, ...content.children] : [])],
    () => {
      keepInPlace();
      schedule();
    },
  );
  const state = list.getState();
  const unsubscribe = [
    state.listenToPosition(itemKey, schedule),
    state.listen("totalSize", schedule),
    state.listen("headerSize", schedule),
  ];
  schedule();
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    pulseAnimation?.cancel();
    if (frame !== null) cancelAnimationFrame(frame);
    observer.disconnect();
    stopObservingResize();
    for (const stop of unsubscribe) stop();
    clear();
  };
  return dispose;
}

export function AssistantCitationSource({
  messageId,
  threadRef,
  itemKey,
  request,
  listRef,
  textInFrame = false,
  quotable = true,
  children,
}: {
  messageId: MessageId;
  threadRef?: ScopedThreadRef;
  itemKey: string;
  request: AssistantCitationTarget | null;
  listRef: RefObject<LegendListRef | null>;
  /** The text sits in a sandboxed frame, where a quote can be neither found nor called changed. */
  textInFrame?: boolean;
  /** Only an agent's words can be quoted. */
  quotable?: boolean;
  children: ReactNode;
}) {
  const m = useMessages();
  const rootRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes this message's DOM for a citation reveal request and scrolls the LegendList to it
  useEffect(() => {
    const root = rootRef.current;
    const list = listRef.current;
    if (!root || !list || !request || request.citation.messageId !== messageId) return;
    return observeAssistantCitationSource({ root, itemKey, request, list, textInFrame }, m);
  }, [itemKey, listRef, messageId, request, textInFrame, m]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="rounded-sm outline-none"
      {...(quotable
        ? {
            "data-assistant-citation-source": messageId,
            "data-assistant-citation-environment": threadRef?.environmentId,
            "data-assistant-citation-thread": threadRef?.threadId,
          }
        : {})}
    >
      {children}
    </div>
  );
}
