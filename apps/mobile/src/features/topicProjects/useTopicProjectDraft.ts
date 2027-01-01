import { useAtomValue } from "@effect/atom-react";
import { topicProjectWorkspace } from "@t3tools/client-runtime/topic-project-model";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { normalizeSelectionOptions } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import { useNowMinuteMs } from "../../lib/clock";
import { serverConfigForCwd, type ModelOption } from "../../lib/modelOptions";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import {
  setStickyComposerModelSelection,
  updateComposerDraftSettings,
  useComposerDraftSettings,
  useStickyComposerModelSelection,
} from "../../state/use-composer-drafts";
import {
  rememberModelOptions,
  withRememberedModelOptions,
} from "../../state/use-model-option-memory";
import { resolveNewThreadRuntimeMode } from "../threads/thread-settings-options";
import { useNewTaskProjectDefaults } from "../threads/use-new-task-project-defaults";
import { resolveTopicProjectModel } from "./topicProjectModel";
import { indexThreadsById, topicProjectDraftKey } from "./topicProjects";
import { useTopicProjects } from "./useTopicProjects";

/** The unsent chat on a project's page: its folder, which nothing shows, and the model it will use. */
export function useTopicProjectDraft(environmentId: EnvironmentId, slug: string) {
  const draftKey = topicProjectDraftKey(environmentId, slug);
  const settings = useComposerDraftSettings(draftKey);
  const sticky = useStickyComposerModelSelection();
  const now = useNowMinuteMs();
  const topicProject = useTopicProjects().find((candidate) => candidate.slug === slug);
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const workspace = topicProjectWorkspace({
    environmentId,
    topicProject,
    projects: useProjects(),
    threads: shells,
    threadsById: indexThreadsById(shells),
  });
  const workspaceId = workspace?.id ?? null;
  const cwd = workspace?.workspaceRoot || null;
  const machineConfig = useEnvironmentServerConfig(environmentId);
  const serverConfig = serverConfigForCwd(machineConfig, cwd);
  const defaults = useNewTaskProjectDefaults(workspace);
  const projectSettings = (
    workspace === null
      ? resolveProjectSettings(machineConfig?.settings ?? DEFAULT_SERVER_SETTINGS, null, null, null)
      : defaults.projectSettings
  ).settings;

  const modelInput = {
    serverConfig,
    defaultModelSelection: projectSettings.defaultModelSelection,
    workspaceId,
    picked: settings.modelSelection ?? null,
    lastUsed: sticky,
    now,
  };
  const { modelOptions, modelSelection } = resolveTopicProjectModel({
    ...modelInput,
    coordinator: true,
  });

  const save = (selection: ModelSelection) => {
    rememberModelOptions(selection);
    updateComposerDraftSettings(draftKey, { modelSelection: selection });
    setStickyComposerModelSelection(selection);
  };
  const pickModel = (option: ModelOption, options?: ReadonlyArray<ProviderOptionSelection>) =>
    save(
      normalizeSelectionOptions(
        options ? { ...option.selection, options } : withRememberedModelOptions(option.selection),
        option.providerDriver,
        option.capabilities,
      ),
    );
  const setModelOptions = (options: ReadonlyArray<ProviderOptionSelection>) => {
    if (modelSelection) save({ ...modelSelection, options });
  };
  return {
    draftKey,
    workspace,
    cwd,
    serverConfig: machineConfig,
    modelOptions,
    modelSelection,
    /** For when the chat cannot be made its project's main one. */
    ordinaryModelSelection: resolveTopicProjectModel({ ...modelInput, coordinator: false })
      .modelSelection,
    pickModel,
    setModelOptions,
    runtimeMode: resolveNewThreadRuntimeMode(
      settings.runtimeMode,
      projectSettings.defaultRuntimeMode,
      serverConfig?.managedPolicy,
    ),
  };
}
