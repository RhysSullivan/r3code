import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

type Chat = { readonly environmentId: string; readonly threadId: string } | null;

const isSameChat = (left: Chat, right: Chat) =>
  left?.environmentId === right?.environmentId && left?.threadId === right?.threadId;

/** The chat that is open on Home, so that it can come back after a restart. */
export function createLastOpenChat(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly readSaved: () => Chat;
  readonly save: (chat: Chat) => void;
  /** Whether a chat is known to be gone, or known to be there. Null as long as nothing says so. */
  readonly isGoneAtom: (chat: ScopedThreadRef) => Atom.Atom<boolean | null>;
}) {
  let lastOpen: Chat | undefined;
  /** The one the app opened again by itself, until the user opens something. */
  let reopened: { readonly chat: ScopedThreadRef; readonly stop: () => void } | null = null;
  const letGo = () => {
    reopened?.stop();
    reopened = null;
  };
  return {
    /** Home's stack shows this chat now, or none. `isOnTop` is off once something was opened from it. */
    record: (chat: ScopedThreadRef | null, isOnTop: boolean): void => {
      if (chat !== null) lastOpen = chat;
      if (reopened !== null && (!isOnTop || !isSameChat(reopened.chat, chat))) letGo();
    },
    /** For when the app leaves the front, rather than on every change of the chat. */
    save: (): void => {
      if (lastOpen !== undefined && !isSameChat(input.readSaved(), lastOpen)) input.save(lastOpen);
    },
    /**
     * Opens the chat again that was open when the app was last used, for a window that has room
     * for it beside the list. Nobody asked for it, so it closes by itself if it turns out to be gone.
     */
    reopen: (actions: {
      readonly open: (chat: ScopedThreadRef) => void;
      readonly close: () => void;
    }): void => {
      const saved = input.readSaved();
      if (saved === null) return;
      const chat = {
        environmentId: EnvironmentId.make(saved.environmentId),
        threadId: ThreadId.make(saved.threadId),
      };
      const isGone = input.isGoneAtom(chat);
      if (input.registry.get(isGone) === true) return;
      actions.open(chat);
      const stop = input.registry.subscribe(isGone, (gone) => {
        if (gone === null || reopened?.chat !== chat) return;
        letGo();
        if (!gone) return;
        lastOpen = null;
        actions.close();
      });
      reopened = { chat, stop };
    },
  };
}
