import { isAgentGroupThread } from "@t3tools/contracts/agentGroups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { scopedThreadKey } from "../../../lib/scopedEntities";
import { projectCoordinatorKeysAtom } from "../../topicProjects/topicProjectsApi";
import type { HomePage } from "./navigation-tab-order";
import type { WorkspaceTab } from "./workspace-tabs-state";

/** The page of Home that lists a chat, which Back leads to from a link. */
const homePageOfThreadAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = JSON.parse(key) as ScopedThreadRef;
  return Atom.make((get): HomePage =>
    isAgentGroupThread(threadId)
      ? "groupChats"
      : get(projectCoordinatorKeysAtom).has(scopedThreadKey(environmentId, threadId))
        ? "projects"
        : "threads",
  );
});

export const homePageOfThread = ({ environmentId, threadId }: ScopedThreadRef) =>
  homePageOfThreadAtom(JSON.stringify({ environmentId, threadId }));

/** The page of Home that is open, for a list that stands outside of the tabs. */
export const openHomePageAtom = Atom.make<HomePage>("projects").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:open-home-page"),
);

/** The chat a route shows, or null for a draft and for any other page. */
export function threadRefOf(
  route: { readonly name: string; readonly params?: object } | undefined,
): ScopedThreadRef | null {
  if (route?.name !== "Thread") return null;
  const { environmentId, threadId } = (route.params ?? {}) as Partial<ScopedThreadRef>;
  return typeof environmentId === "string" && typeof threadId === "string"
    ? { environmentId, threadId }
    : null;
}

/** A section, or the page of a chat, which can still change as the projects load. */
type Shown = WorkspaceTab | Atom.Atom<HomePage>;

let show: ((tab: Shown) => void) | undefined;

/** The workspace on screen, for what opens a page from outside of React. */
export function registerWorkspaceTabs(select: (tab: Shown) => void) {
  show = select;
  return () => {
    if (show === select) show = undefined;
  };
}

/** Puts a section under whatever page opens next, without going there. */
export function showWorkspaceTab(tab: Shown) {
  show?.(tab);
}
