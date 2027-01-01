import { resolveTopicProjectModel as resolveSharedTopicProjectModel } from "@t3tools/client-runtime/topic-project-model";

import { buildModelOptions, type ModelOption } from "../../lib/modelOptions";

/** The models a project's chat can start on, and the one it starts on unless the user picks. */
export const resolveTopicProjectModel = (
  input: Omit<Parameters<typeof resolveSharedTopicProjectModel<ModelOption>>[0], "buildOptions">,
) =>
  resolveSharedTopicProjectModel({
    ...input,
    buildOptions: (serverConfig, current, workspaceId) =>
      buildModelOptions(serverConfig, current, undefined, workspaceId),
  });
