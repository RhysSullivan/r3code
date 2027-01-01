import { useAtomValue } from "@effect/atom-react";
import { isSameThread, projectListOf } from "@t3tools/client-runtime/project-list";
import { createProjectList } from "@t3tools/client-runtime/state/project-list";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { preferencesAtom, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";

export { isSameThread };

export const {
  changeProjectList,
  openProjectList,
  projectListAtom,
  projectListItemsAtom,
  projectListOffsets,
  startWithConversation,
} = createProjectList({
  registry: appAtomRegistry,
  preferenceAtom: Atom.make((get) => get(preferencesAtom).projectList),
  save: (projectList) => void savePreferences({ projectList }),
});

/** Keeps the list of `host` beside the chat it leads to, which may belong to another project. */
export const keepProjectListBeside = (host: ScopedThreadRef, thread: ScopedThreadRef) =>
  changeProjectList({ host, thread: isSameThread(host, thread) ? undefined : thread });

/** The project chat whose list belongs beside this chat. */
export const useProjectListHost = (chat: ScopedThreadRef): ScopedThreadRef =>
  projectListOf(useAtomValue(projectListAtom), chat, true) ?? chat;
