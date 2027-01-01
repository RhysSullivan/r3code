import {
  createProjectChatStarter,
  type NewChatFailure,
} from "@t3tools/client-runtime/state/project-chat";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";

import { randomUUID } from "../../platform/native.ts";
import type { DraftAttachment } from "../../state/composerAttachments.ts";
import { newChatTitle } from "../../state/newChat.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { enqueueNewChat } from "../../state/threadOutbox.ts";
import { projectHasThreadsAtom } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";

const startNewChat = createProjectChatStarter<DraftAttachment>({
  registry: appAtomRegistry,
  projectEnvironment,
  vcsEnvironment,
  serverConfigsAtom: environmentServerConfigsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  enqueue: async ({ creation, ...message }) => {
    const saved = await enqueueNewChat({
      ...message,
      title: newChatTitle(message.text, message.attachments),
      projectId: creation.projectId,
      projectTitle: creation.projectTitle,
      projectCwd: creation.projectCwd,
      workspaceMode: creation.workspaceMode,
      branch: creation.branch,
      startFromOrigin: creation.startFromOrigin === true,
      ...(creation.captain ? { captain: true } : {}),
      ...(creation.captainForProject ? { captainForProject: true } : {}),
    });
    if (saved === null || saved === "removed") throw new Error("The chat was not saved");
  },
});

/**
 * Starts a chat in the folder's default workspace. Nothing asks the user about folders here, so a
 * workspace that cannot be prepared is a failure.
 */
export async function startProjectChat(input: {
  readonly environmentId: EnvironmentId;
  /** Null when the machine has no folder yet; the chat then runs in its scratch folder. */
  readonly workspace: EnvironmentProject | null;
  readonly text: string;
  readonly attachments: ReadonlyArray<DraftAttachment>;
  readonly context: OrchestrationMessageContext | undefined;
  readonly modelSelection: ModelSelection;
  /** The model instead when the chat ends up an ordinary one. */
  readonly ordinaryModelSelection: ModelSelection;
  /** The user's pick. Without one the folder's settings decide, its t3.json included. */
  readonly runtimeMode?: RuntimeMode | undefined;
  /**
   * Makes the new chat its project's main one before its first message can leave the phone. False
   * starts an ordinary chat. Must not reject.
   */
  readonly fileAsCoordinator: (thread: ScopedThreadRef) => Promise<boolean>;
}): Promise<
  | { readonly failure: NewChatFailure }
  | { readonly failure: null; readonly threadRef: ScopedThreadRef; readonly title: string }
> {
  const { attachments, context, environmentId, runtimeMode, text, workspace } = input;
  const result = await startNewChat({
    environmentId,
    workspace,
    workspaceHasThreads:
      workspace !== null && appAtomRegistry.get(projectHasThreadsAtom(environmentId)(workspace.id)),
    draft: { text, attachments, context, runtimeMode },
    modelSelection: input.modelSelection,
    ordinaryModelSelection: input.ordinaryModelSelection,
    metadata: {
      commandId: randomUUID(),
      messageId: randomUUID(),
      threadId: randomUUID(),
      createdAt: new Date().toISOString(),
    },
    fileAsCoordinator: ({ id }) => input.fileAsCoordinator({ environmentId, threadId: id }),
  });
  if (result.kind === "failed") return { failure: result.failure };
  const { message } = result;
  return {
    failure: null,
    threadRef: { environmentId, threadId: message.threadId },
    title: newChatTitle(message.text, message.attachments),
  };
}
