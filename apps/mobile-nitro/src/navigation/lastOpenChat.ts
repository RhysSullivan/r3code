import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import {
  environmentCatalog,
  environmentPresentations,
  environmentShell,
} from "../state/environments.ts";
import { readPreferences, savePreferences } from "../state/preferences.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { environmentThreadDetails, environmentThreadShells } from "../state/threads.ts";
import { createLastOpenChat } from "./lastOpenChat.logic.ts";

const isGoneAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = JSON.parse(key) as ScopedThreadRef;
  return Atom.make((get) => {
    if (
      get(environmentCatalog.catalogValueAtom).isReady &&
      !get(environmentPresentations.presentationsAtom).has(environmentId)
    ) {
      return true;
    }
    const shell = get(environmentShell.stateValueAtom(environmentId));
    if (shell.removedAt.has(threadId)) return true;
    // A saved row can be older than the removal of its chat.
    const isListed = get(environmentThreadShells.environmentThreadIndexAtom(environmentId)).has(
      threadId,
    );
    if (shell.status === "live" && isListed) return false;
    // Lists leave out older chats, so one without a row says it by itself.
    if (get(environmentThreadDetails.statusAtom({ environmentId, threadId })) === "deleted") {
      return true;
    }
    const thread = get(environmentThreadDetails.threadAtom({ environmentId, threadId }));
    return thread !== null && thread.projection.thread.archivedAt !== null ? true : null;
  });
});

export const lastOpenChat = createLastOpenChat({
  registry: appAtomRegistry,
  readSaved: () => readPreferences().lastOpenChat,
  save: (chat) => void savePreferences({ lastOpenChat: chat }),
  isGoneAtom: (chat) => isGoneAtom(JSON.stringify(chat)),
});
