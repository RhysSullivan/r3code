import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type NewTopicProjectSubmission,
  resolveNewTopicProjectWorkspace,
} from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TopicProjectDetail } from "@t3tools/contracts/topicProject";
import { useMessages } from "gt-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readEnvironmentSettings } from "../../hooks/useSettings";
import { topicProjectCommands, topicProjectErrorMessage } from "../../lib/topicProjects";
import { readProjects, readThreadShells } from "../../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../../state/environments";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { topicProjectDraftId } from "./TopicProjectComposer";
import { resolveTopicProjectModel } from "./topicProjects.logic";

/** The folder and model a new project's main chat gets, without asking. */
function readCoordinatorDefaults(environmentId: EnvironmentId) {
  const workspace = resolveNewTopicProjectWorkspace(
    readProjects().filter(
      (project) => project.environmentId === environmentId && project.archivedAt == null,
    ),
    readThreadShells().filter((thread) => thread.environmentId === environmentId),
  );
  const { stickyActiveProvider, stickyModelSelectionByProvider } = useComposerDraftStore.getState();
  const modelSelection = resolveTopicProjectModel({
    settings: readEnvironmentSettings(environmentId),
    providers: resolveProvidersForCwd(
      readEnvironmentProviders(environmentId) ?? [],
      workspace?.workspaceRoot ?? null,
    ),
    managedPolicy: readEnvironment(environmentId)?.serverConfig?.managedPolicy,
    workspace,
    stickyModel:
      stickyActiveProvider === null
        ? null
        : (stickyModelSelectionByProvider[stickyActiveProvider] ?? null),
    now: Date.now(),
  });
  return {
    // The server picks its own for whatever this client cannot see.
    ...(workspace === null ? {} : { workspaceProjectId: workspace.id }),
    ...(modelSelection === null ? {} : { modelSelection }),
  };
}

/**
 * Makes a project together with its main chat, whose captain gets the user's `context` as their
 * first message or greets them. Resolves to the project, or to why there is none.
 */
export function useCreateTopicProject() {
  const m = useMessages();
  const run = useOrchestrationCommand(topicProjectCommands.create, { reportFailure: false });
  return async (
    environmentId: EnvironmentId,
    { requestId, name, context }: NewTopicProjectSubmission,
  ): Promise<{ readonly project: TopicProjectDetail } | { readonly error: string }> => {
    const result = await run({
      environmentId,
      input: {
        name,
        startCoordinator: true,
        requestId,
        creationSource: "web",
        ...(context === "" ? {} : { context }),
        ...readCoordinatorDefaults(environmentId),
      },
    });
    if (result._tag === "Failure") {
      return { error: topicProjectErrorMessage(squashAtomCommandFailure(result), m) };
    }
    const project = result.value;
    const { capabilities } = readEnvironment(environmentId)?.serverConfig?.environment ?? {};
    if (context !== "" && capabilities?.topicProjectContext !== true) {
      // An older server drops the message, so it waits in the chat's composer to be sent there.
      useComposerDraftStore
        .getState()
        .setPrompt(
          project.coordinatorThreadId === null
            ? topicProjectDraftId(environmentId, project.slug)
            : scopeThreadRef(environmentId, project.coordinatorThreadId),
          context,
        );
    }
    return { project };
  };
}
