import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  environmentsForNewThreads,
  projectHasReadyProvider,
  resolveNewThreadProject,
} from "@t3tools/client-runtime/state/new-thread-project";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { hasPendingKeys } from "../components/chat/pendingKeys";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import {
  composerDraftHasUserContent,
  type DraftId,
  type DraftSessionState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readProjects, readThreadShell } from "../state/entities";
import { environmentSummaries } from "../state/presentation";
import { environmentServerConfigsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";

/** Whether the user has put nothing into the draft yet, so a new thread takes it over. */
export function isDraftEmpty(draftId: DraftId): boolean {
  return (
    !hasPendingKeys(draftId) &&
    countPreparingComposerImages(draftId) === 0 &&
    !composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(draftId))
  );
}

/** The machine the user picked by hand for `draft`. */
export const pickedMachine = (
  draft: Pick<DraftSessionState, "environmentId" | "environmentSelection"> | null,
): EnvironmentId | null => (draft?.environmentSelection === "manual" ? draft.environmentId : null);

/** `pickedMachine` of the empty draft that a new thread in `project` takes over. */
export function readPickedMachine(project: EnvironmentProject): EnvironmentId | null {
  const draft = useComposerDraftStore
    .getState()
    .getDraftSessionByLogicalProjectKey(
      deriveLogicalProjectKeyFromSettings(
        project,
        selectProjectGroupingSettings(getClientSettings()),
      ),
    );
  return draft !== null &&
    draft.promotedTo == null &&
    readThreadShell(scopeThreadRef(draft.environmentId, draft.threadId)) === null &&
    isDraftEmpty(draft.draftId)
    ? pickedMachine(draft)
    : null;
}

/** Where a new thread opens when the user named `project` but not a machine. */
export function readNewThreadProject(
  project: EnvironmentProject,
  picked = readPickedMachine(project),
): EnvironmentProject {
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
  return resolveNewThreadProject({
    project,
    projects: readProjects(),
    settings: selectProjectGroupingSettings(getClientSettings()),
    startOn: environmentsForNewThreads(connectedIds, configs, (id) =>
      readEnvironmentScope(id, AuthOrchestrationOperateScope),
    ),
    picked,
    hasReadyProvider: ({ environmentId, id }) =>
      projectHasReadyProvider(
        connectedIds.includes(environmentId) &&
          readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
        configs.get(environmentId),
        id,
      ),
  });
}

export function readNewThreadProjectRef(projectRef: ScopedProjectRef): ScopedProjectRef {
  const project = readProject(projectRef);
  if (project === null) return projectRef;
  const target = readNewThreadProject(project);
  return target === project ? projectRef : scopeProjectRef(target.environmentId, target.id);
}
