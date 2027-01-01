import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { serverConfigForCwd } from "@t3tools/client-runtime/selectable-models";
import { resolveTopicProjectModel } from "@t3tools/client-runtime/topic-project-model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";

import { projectSettingsOf } from "../../state/newChat.ts";
import { buildModelOptions } from "../modelPicker/modelOptions.ts";

/** The model a project's main chat starts on unless the user picks one. */
export const defaultProjectChatModel = (
  config: ServerConfig | null,
  workspace: EnvironmentProject | null,
  lastUsed: ModelSelection | null,
  now = Date.now(),
): ModelSelection | null =>
  resolveTopicProjectModel({
    serverConfig: serverConfigForCwd(config, workspace?.workspaceRoot || null),
    defaultModelSelection: projectSettingsOf(config, workspace).defaultModelSelection ?? null,
    workspaceId: workspace?.id ?? null,
    picked: null,
    lastUsed,
    now,
    coordinator: true,
    buildOptions: buildModelOptions,
  }).modelSelection;
