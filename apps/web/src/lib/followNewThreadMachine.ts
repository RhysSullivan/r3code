import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Atom from "effect/reactivity/Atom";

import { type DraftId, type DraftSessionState, useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { hasActiveVoiceInput } from "../speech/voiceInputSession";
import { readProject } from "../state/entities";
import { environmentSummaries } from "../state/presentation";
import { environmentProjects } from "../state/projects";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentSession } from "../state/session";
import { retargetDraft } from "./moveDraftToProject";
import { isDraftEmpty, pickedMachine, readNewThreadProject } from "./newThreadProject";

/** The checkout of `projectRef` on a connected machine that asks for new threads, if that is another one. */
const askingProjectAtom = (projectRef: ScopedProjectRef) =>
  Atom.make((get): EnvironmentProject | null => {
    // Everything `readNewThreadProject` reads about the machines.
    get(environmentProjects.projectsAtom);
    for (const id of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
      get(environmentSession.sessionStateAtom(id));
    }
    const configs = get(environmentServerConfigsAtom);
    const project = readProject(projectRef);
    const target = project && readNewThreadProject(project, null);
    return target &&
      target.environmentId !== projectRef.environmentId &&
      configs.get(target.environmentId)?.settings.newThreadsStartHere === true
      ? target
      : null;
  }).pipe(Atom.withLabel("web-asking-project"));

const askingProjectFor = (draft: DraftSessionState) =>
  askingProjectAtom(scopeProjectRef(draft.environmentId, draft.projectId));

let stopFollowing = () => {};

/**
 * The start page opens its draft once this machine is ready, often before one that asks for new
 * threads has connected. Moves that draft there when it has, unless the user got to the draft first.
 */
export function followNewThreadMachine(
  draftId: DraftId,
  isOpen: () => boolean,
  askingProject: (
    draft: DraftSessionState,
  ) => Atom.Atom<EnvironmentProject | null> = askingProjectFor,
): void {
  stopFollowing();
  const opened = useComposerDraftStore.getState().getDraftSession(draftId);
  if (opened === null) return;
  let stopped = false;
  let unsubscribe = () => {};
  const stop = () => {
    stopped = true;
    unsubscribe();
  };
  stopFollowing = stop;
  unsubscribe = appAtomRegistry.subscribe(
    askingProject(opened),
    (target) => {
      if (stopped || target === null) return;
      const store = useComposerDraftStore.getState();
      const draft = store.getDraftSession(draftId);
      if (
        !isOpen() ||
        draft === null ||
        draft.promotedTo != null ||
        draft.environmentId !== opened.environmentId ||
        draft.projectId !== opened.projectId ||
        // Also set by picking a branch or worktree, but not by the branch the composer fills in.
        pickedMachine(draft) !== null ||
        draft.workspaceExplicit === true
      ) {
        return stop();
      }
      if (!isDraftEmpty(draftId) || hasActiveVoiceInput(draftId)) return;
      stop();
      retargetDraft(draftId, draft, target);
      const settings = appAtomRegistry
        .get(environmentServerConfigsAtom)
        .get(target.environmentId)?.settings;
      if (settings && draft.runtimeMode === opened.runtimeMode) {
        store.setDraftThreadContext(draftId, {
          runtimeMode: resolveProjectSettings(settings, target.id, target).settings
            .defaultRuntimeMode,
        });
      }
    },
    { immediate: true },
  );
  // The first call can stop before there is anything to unsubscribe.
  if (stopped) unsubscribe();
}
