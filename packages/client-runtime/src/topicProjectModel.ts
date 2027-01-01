import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { projectCoordinatorDefaultModel } from "@t3tools/shared/listedModels";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import {
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
  resolveSelectableModelSelection,
} from "./selectableModels.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import type { ThreadsById } from "./topicProjectDetails.ts";
import {
  resolveTopicProjectWorkspace,
  topicProjectThreads,
  type TopicProject,
} from "./topicProjects.ts";

export type TopicProjectModelOption = Parameters<
  typeof resolveNewTaskModelSelection
>[0]["modelOptions"][number];

/** The models a project's chat can start on, and the one it starts on unless the user picks. */
export function resolveTopicProjectModel<Option extends TopicProjectModelOption>(input: {
  readonly serverConfig: ServerConfig | null;
  readonly defaultModelSelection: ModelSelection | null;
  readonly workspaceId: ProjectId | null;
  readonly picked: ModelSelection | null;
  readonly lastUsed: ModelSelection | null;
  readonly now: number;
  /** False for an ordinary chat, which starts on the default for new threads. */
  readonly coordinator: boolean;
  /** The app's rows for the models of a project's folder, with `current` among them. */
  readonly buildOptions: (
    serverConfig: ServerConfig | null,
    current: ModelSelection | null,
    workspaceId: ProjectId | null,
  ) => ReadonlyArray<Option>;
}) {
  const { serverConfig, workspaceId } = input;
  const picked = resolveSelectableModelSelection(serverConfig, input.picked, workspaceId);
  const coordinatorDefault =
    input.coordinator && serverConfig
      ? projectCoordinatorDefaultModel(
          serverConfig,
          workspaceId,
          input.defaultModelSelection?.instanceId ?? null,
        )
      : null;
  const projectDefault =
    coordinatorDefault ??
    resolveDefaultableModelSelection(serverConfig, input.defaultModelSelection, workspaceId);
  const lastUsed = resolveDefaultableModelSelection(serverConfig, input.lastUsed, workspaceId);
  const modelOptions = input.buildOptions(
    serverConfig,
    picked ?? projectDefault ?? lastUsed,
    workspaceId,
  );
  const { selection: modelSelection } = resolveNewThreadModelSelection({
    defaultSelection: resolveNewTaskModelSelection({
      draftSelection: picked,
      projectDefaultSelection: projectDefault,
      stickySelection: lastUsed,
      modelOptions,
    }),
    explicitSelection: picked ?? (projectDefault ? null : lastUsed),
    fallbackSelection: serverConfig?.settings.fallbackModelSelection ?? null,
    providers: serverConfig?.providers ?? [],
    ...(serverConfig ? { settings: serverConfig.settings } : {}),
    projectId: workspaceId,
    now: input.now,
  });
  return { modelOptions, modelSelection };
}

/** The folder a new chat of the project starts in on that machine, which nothing shows. */
export function topicProjectWorkspace(input: {
  readonly environmentId: EnvironmentId;
  readonly topicProject: TopicProject | undefined;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly threadsById: ThreadsById;
}): EnvironmentProject | null {
  const { topicProject } = input;
  const onMachine = (item: { readonly environmentId: EnvironmentId }) =>
    item.environmentId === input.environmentId;
  return resolveTopicProjectWorkspace({
    repos: topicProject?.copies.find(onMachine)?.project.repos ?? [],
    workspaces: input.projects.filter(
      (project) => onMachine(project) && project.archivedAt == null,
    ),
    projectThreads: topicProject
      ? topicProjectThreads(topicProject, input.threadsById).filter(onMachine)
      : [],
    environmentThreads: input.threads.filter(onMachine),
  });
}
