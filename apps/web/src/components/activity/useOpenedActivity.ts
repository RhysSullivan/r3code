import { type ActivityItem, afterLeaving } from "@t3tools/client-runtime/activity";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

/** Longer than any chat takes to come on screen. */
const ON_THE_WAY_MS = 5_000;

/** What the user opened, and which chats can still be on screen until its own is. */
interface Opened {
  readonly item: ActivityItem;
  readonly via: ReadonlyArray<string | null>;
}

/** From the message that opened back to the one that left. */
export interface WayBack {
  /** It did not leave after all. The user can have gone on meanwhile, and then stays there. */
  readonly stay: () => void;
  /** The user takes it back. What this gives is for when that fails. */
  readonly undo: () => () => void;
}

const rowButton = (key: string) =>
  document.querySelector<HTMLElement>(`[data-activity="${CSS.escape(key)}"]`);

/**
 * Which message the user has open from the list. Once they settle or snooze it, the next one opens
 * at once: with the key that does so pressed again and again they go through the list one by one,
 * also when the chats come on screen later than that.
 */
export function useOpenedActivity(input: {
  readonly items: ReadonlyArray<ActivityItem>;
  readonly snoozed: ReadonlyArray<ActivityItem>;
  /** The key of the chat on screen. */
  readonly openChat: string | null;
  /** Brings a message on screen. */
  readonly show: (item: ActivityItem) => void;
  /** The user went to a chat on their own. Runs while rendering. */
  readonly onElsewhere: () => void;
}) {
  const { items, snoozed, openChat, show, onElsewhere } = input;
  const [opened, setOpened] = useState<Opened | null>(null);
  const isThere = opened !== null && openChat === opened.item.project;
  /** Its chat is about to be on screen, as while the user goes through several in a row. */
  const isOnTheWay = opened !== null && !isThere && opened.via.includes(openChat);
  const openItem = opened !== null && (isThere || isOnTheWay) ? opened.item : null;
  const [wasOpen, setWasOpen] = useState(openChat);
  if (openChat !== null && openChat !== wasOpen) {
    setWasOpen(openChat);
    if (isThere) setOpened({ item: opened.item, via: [] });
    else if (!isOnTheWay) onElsewhere();
  }

  const open = (item: ActivityItem) => {
    const next: Opened = {
      item,
      via:
        openChat === item.project
          ? []
          : [
              ...(opened !== null && isOnTheWay ? [...opened.via, opened.item.project] : []),
              openChat,
            ],
    };
    setOpened(next);
    // The user can have gone elsewhere before its chat came on screen.
    setTimeout(
      () => setOpened((current) => (current === next ? { item, via: [] } : current)),
      ON_THE_WAY_MS,
    );
    show(item);
  };
  /**
   * Goes to a message and gives the one the user was at. `from` is where they must still be, when
   * it is not them who asks for it.
   */
  const goTo = useStableCallback((item: ActivityItem, from: ActivityItem | null) => {
    if (from !== null && openItem?.id !== from.id) return null;
    open(item);
    return openItem;
  });

  /** The list as it was when the open message was last in it. */
  const lastSeen = useRef<{ readonly id: string; readonly order: ReadonlyArray<string> }>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers where the open message was for when a reply settles it, which takes it off the list
  useEffect(() => {
    if (openItem !== null && items.some(({ id }) => id === openItem.id)) {
      lastSeen.current = { id: openItem.id, order: items.map(({ id }) => id) };
    }
  }, [openItem, items]);

  return {
    openItem,
    open,
    /**
     * To call just before a message leaves its list. If it is the open one, the one below it opens,
     * or else the one above. Gives the way back then.
     */
    leave: useStableCallback((item: ActivityItem): WayBack | null => {
      const list = [items, snoozed].find((all) => all.some(({ id }) => id === item.id));
      const order =
        list?.map(({ id }) => id) ??
        (lastSeen.current?.id === item.id ? lastSeen.current.order : []);
      const next = afterLeaving(list ?? items, order, item.id);
      if (next === null) return null;
      // The keyboard goes on from the same place too.
      if (document.activeElement === rowButton(item.key)) rowButton(next.key)?.focus();
      if (openItem?.id !== item.id) return null;
      open(next);
      return {
        stay: () => void goTo(item, next),
        undo: () => {
          const left = goTo(item, null);
          return () => void (left === null ? null : goTo(left, item));
        },
      };
    }),
    /** It was settled while the user had it open, as by their reply. */
    isDone: (item: ActivityItem) =>
      item.state === "settled" && item.id === openItem?.id && openItem.state !== "settled",
  };
}
