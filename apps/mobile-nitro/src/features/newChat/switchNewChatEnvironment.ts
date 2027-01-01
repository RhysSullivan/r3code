import { findSameRepositoryFolderProject } from "@t3tools/client-runtime/state/project-grouping";
import { readRefExists } from "@t3tools/client-runtime/state/vcs";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { type NewChatDraft, newChatDraftAtom, updateNewChat } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import type { useNewChatContext } from "./newChatContext.ts";

/** Moves an unsent chat to another machine, with its project and base branch where that has them. */
export function switchNewChatEnvironment(
  draft: NewChatDraft,
  context: Pick<
    ReturnType<typeof useNewChatContext>,
    "allProjects" | "environmentId" | "project" | "workspaceMode"
  >,
  chosen: EnvironmentId,
) {
  const { allProjects, environmentId, project, workspaceMode } = context;
  if (chosen !== environmentId) {
    // An open project at the same folder of the repository on the other machine, else the same title.
    const onChosen = allProjects.filter((entry) => entry.environmentId === chosen);
    const match =
      (project ? findSameRepositoryFolderProject(project, onChosen) : undefined) ??
      onChosen.find((entry) => entry.title === project?.title);
    // A base picked for a new worktree goes along; one the destination lacks falls back below.
    const base =
      match !== undefined && match.workspaceRoot !== "" && workspaceMode === "worktree"
        ? draft.baseBranch
        : null;
    updateNewChat({
      environmentId: chosen,
      projectId: match?.id ?? null,
      baseBranch: base,
      repositories: null,
    });
    if (match !== undefined && base !== null) {
      void readRefExists(appAtomRegistry, vcsEnvironment.readRefs, {
        environmentId: chosen,
        cwd: match.workspaceRoot,
        name: base,
      }).then((exists) => {
        const current = appAtomRegistry.get(newChatDraftAtom);
        if (
          exists === false &&
          current?.environmentId === chosen &&
          current.projectId === match.id &&
          current.baseBranch === base
        )
          updateNewChat({ baseBranch: null });
      });
    }
  }
  updateNewChat({ environmentPicked: true });
}
