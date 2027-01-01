import { isInFront, watchSeenMessages } from "@t3tools/client-runtime/seen-messages";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";

import { getDocumentActivity } from "../../lib/documentActivity";
import { isFromUser, USER_INPUTS } from "../../lib/userInput";
import { reportSeen, wasInputWithin } from "../../lib/userPresence";
import { environmentThreadShells } from "../../state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";

/** The click that opened the chat came before its messages did. */
const OPENED_WITHIN_MS = 3_000;
const SPOKEN = new Set(["message", "sent-message", "html-render", "proposed-plan"]);

/** The ids of the messages in view that nothing covers. */
function messagesInFront(viewport: HTMLElement): ReadonlyArray<string> {
  const { documentElement } = viewport.ownerDocument;
  const box = viewport.getBoundingClientRect();
  // Only what is inside the window too.
  const view = {
    left: Math.max(0, box.left),
    right: Math.min(documentElement.clientWidth, box.right),
    top: Math.max(0, box.top),
    bottom: Math.min(documentElement.clientHeight, box.bottom),
  };
  /** Dialogs, menus and the composer can be above a message. */
  const isOnTop = (row: HTMLElement, { top, bottom }: DOMRect) => {
    const shown = viewport.ownerDocument.elementFromPoint(
      (view.left + view.right) / 2,
      (Math.max(top, view.top) + Math.min(bottom, view.bottom)) / 2,
    );
    return shown !== null && row.contains(shown);
  };
  return [...viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")].flatMap((row) => {
    const { timelineRowKind: kind = "", timelineRowId, messageId } = row.dataset;
    const id = kind === "message" ? messageId : timelineRowId;
    if (id === undefined || !SPOKEN.has(kind)) return [];
    const place = row.getBoundingClientRect();
    return isInFront(place, view) && isOnTop(row, place) ? [id] : [];
  });
}

/** Tells the chat's machine which of its messages the user has in front of them. */
export function useSeenMessages(viewport: HTMLElement | null, threadRef: ScopedThreadRef | null) {
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the window for input, to read then what is in view
  useEffect(() => {
    const window = viewport?.ownerDocument.defaultView;
    if (!viewport || !window || environmentId === undefined || threadId === undefined) return;
    const ref = { environmentId, threadId };
    const watch = watchSeenMessages({
      inFront: () => {
        const { visible, focused } = getDocumentActivity(window);
        if (!visible || !focused) return [];
        const messages = messagesInFront(viewport);
        const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref));
        // Its card is above the composer, wherever the chat is.
        const card = shell?.source.pendingRuntimeRequest?.id;
        return card === undefined || messages.length === 0 ? messages : [...messages, card];
      },
      onSeen: (ids) => reportSeen(ref, ids),
    });
    const onInput = (event: Event) => {
      if (isFromUser(event)) watch.onInput();
    };
    for (const input of USER_INPUTS) {
      window.addEventListener(input, onInput, { capture: true, passive: true });
    }
    if (wasInputWithin(OPENED_WITHIN_MS)) watch.onInput();
    return () => {
      watch.stop();
      for (const input of USER_INPUTS) {
        window.removeEventListener(input, onInput, { capture: true });
      }
    };
  }, [viewport, environmentId, threadId]);
}
