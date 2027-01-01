import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { isSameThread, type ProjectListPreference } from "../projectList.ts";

/**
 * The list of a project the user keeps beside the chats: whether it is open, and the one being
 * worked through with the chat it last led to, which may belong to another project.
 */
export function createProjectList(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly preferenceAtom: Atom.Atom<ProjectListPreference>;
  readonly save: (preference: ProjectListPreference) => void;
}) {
  const { registry } = input;
  const projectListAtom = Atom.make((get) => get(input.preferenceAtom)).pipe(
    Atom.keepAlive,
    Atom.withLabel("project-list"),
  );
  const changeProjectList = (change: Partial<ProjectListPreference>) =>
    input.save({ ...registry.get(projectListAtom), ...change });
  return {
    projectListAtom,
    /** For a page that was covered, whose last render may be from before the user closed the list. */
    isProjectListOpen: () => registry.get(projectListAtom).isOpen,
    changeProjectList,
    /** Opens the list of `host` beside `chat`, which is its own or one it led to. */
    openProjectList: (host: ScopedThreadRef, chat: ScopedThreadRef) =>
      changeProjectList({
        isOpen: true,
        host,
        thread: isSameThread(host, chat) ? undefined : chat,
      }),
    /** For a chat the user picks: it starts with its conversation, whatever list was open. */
    startWithConversation: () => {
      const { isOpen, thread } = registry.get(projectListAtom);
      if (isOpen || thread !== undefined) changeProjectList({ isOpen: false, thread: undefined });
    },
    /** Where each list was left, by its project chat, for when the user comes back to it. */
    projectListOffsets: new Map<string, number>(),
    /** The item each list last led to, by its project chat. */
    projectListItemsAtom: Atom.make<ReadonlyMap<string, string>>(new Map()).pipe(
      Atom.keepAlive,
      Atom.withLabel("project-list-items"),
    ),
  };
}
