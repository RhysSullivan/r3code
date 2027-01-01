import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { trimMessageText } from "@t3tools/shared/model";

import { resolveNewThreadRuntimeMode } from "./contractLabels.ts";
import type { EnvironmentProject } from "./state/models.ts";

/** The ids and time a new chat is sent with, also when it is sent again. */
export interface ProjectChatMetadata {
  readonly commandId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly createdAt: string;
}

/** What the user wrote on a project's page. */
export interface ProjectChatDraft<Attachment> {
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
}

/** The message that starts a project's chat, for an app to put into its outbox. */
export interface ProjectChatMessage<Attachment> {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly commandId: CommandId;
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly context?: OrchestrationMessageContext;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly creation: {
    readonly projectId: ProjectId;
    readonly projectTitle: string;
    readonly projectCwd: string;
    readonly workspaceMode: "local" | "worktree";
    readonly branch: string | null;
    readonly worktreePath: null;
    readonly startFromOrigin?: boolean;
    readonly startsFromRepositoryDefaults?: boolean;
    readonly captain?: boolean;
    readonly captainForProject?: boolean;
  };
  readonly createdAt: string;
}

/** What a new worktree starts from. The default may only exist as origin/<default>. */
export const newWorktreeBase = <
  Branch extends {
    readonly name: string;
    readonly current: boolean;
    readonly isDefault: boolean;
    readonly isRemote?: boolean | undefined;
  },
>(
  branches: ReadonlyArray<Branch>,
): Branch | null =>
  branches.find((branch) => branch.isDefault) ??
  branches.find((branch) => !branch.isRemote && branch.current) ??
  null;

/**
 * The message as it is sent: to a captain of the project's work once the chat is its main one, else
 * to an ordinary chat with the model for those.
 */
export const asFiledChat = <Attachment>(
  message: ProjectChatMessage<Attachment>,
  coordinates: boolean,
  ordinaryModelSelection: ModelSelection,
): ProjectChatMessage<Attachment> =>
  coordinates
    ? { ...message, creation: { ...message.creation, captain: true, captainForProject: true } }
    : { ...message, modelSelection: ordinaryModelSelection };

/** The opening message of a chat written on a project's page, with the workspace it starts in. */
export function newChatMessage<Attachment>(input: {
  readonly project: Pick<EnvironmentProject, "environmentId" | "id" | "title" | "workspaceRoot">;
  readonly workspace: { readonly mode: "local" | "worktree"; readonly branch: string | null };
  readonly isGitRepo: boolean;
  readonly settings: Pick<ServerSettings, "defaultRuntimeMode" | "newWorktreesStartFromOrigin">;
  readonly managedPolicy: ServerConfig["managedPolicy"];
  readonly draft: ProjectChatDraft<Attachment>;
  readonly modelSelection: ModelSelection;
  readonly metadata: ProjectChatMetadata;
}): ProjectChatMessage<Attachment> {
  const { draft, isGitRepo, metadata, project, settings, workspace } = input;
  const newWorktree = workspace.mode === "worktree";
  return {
    environmentId: project.environmentId,
    threadId: ThreadId.make(metadata.threadId),
    messageId: MessageId.make(metadata.messageId),
    commandId: CommandId.make(metadata.commandId),
    text: trimMessageText(draft.text),
    attachments: draft.attachments,
    ...(draft.context === undefined ? {} : { context: draft.context }),
    modelSelection: input.modelSelection,
    runtimeMode: resolveNewThreadRuntimeMode(
      draft.runtimeMode,
      settings.defaultRuntimeMode,
      input.managedPolicy,
    ),
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    creation: {
      projectId: project.id,
      projectTitle: project.title,
      projectCwd: project.workspaceRoot,
      workspaceMode: workspace.mode,
      branch: newWorktree ? workspace.branch : null,
      worktreePath: null,
      ...(newWorktree && isGitRepo && settings.newWorktreesStartFromOrigin
        ? { startFromOrigin: true }
        : {}),
      ...(newWorktree && !isGitRepo ? { startsFromRepositoryDefaults: true } : {}),
    },
    createdAt: metadata.createdAt,
  };
}

/** Whether it says something and has a workspace to start in. */
export const canStartProjectChat = ({
  text,
  attachments,
  creation,
}: Pick<ProjectChatMessage<unknown>, "text" | "attachments" | "creation">): boolean =>
  (text.trim() !== "" || attachments.length > 0) &&
  (creation.workspaceMode !== "worktree" ||
    Boolean(creation.branch) ||
    creation.startsFromRepositoryDefaults === true);
