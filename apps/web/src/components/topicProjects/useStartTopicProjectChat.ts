import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import type { DraftId } from "../../composerDraftStore";
import { readEnvironmentSettings } from "../../hooks/useSettings";
import { resolveNewDraftStartFromOrigin } from "../../lib/chatThreadActions";
import { buildMessageContext } from "../../lib/composerContextRecords";
import { readT3ProjectFile } from "../../lib/t3ProjectFileDefaults";
import { topicProjectCommands, useTopicProjectAction } from "../../lib/topicProjects";
import { newMessageId } from "../../lib/utils";
import { readThreadShells } from "../../state/entities";
import { readEnvironment } from "../../state/environments";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { ensureWorktreeLayoutApproved } from "../../worktreeLayoutApproval";
import { readWorktreeBaseBranch } from "../../worktreeRepositoryChoiceStore";
import {
  boundAttachmentIds,
  type ComposerSendSnapshot,
  deriveComposerSendTitle,
  withMessageContext,
} from "../ChatView.logic";
import { prepareTurnAttachments } from "../chat/chatViewSend";
import { stackedThreadToast, toastManager } from "../ui/toast";

// A stalled host must not hold the message back; without the file the server default applies.
const PROJECT_FILE_WAIT_MS = 5_000;

/** The checkout or new worktree an ordinary new thread of this workspace would start in. */
async function readWorkspaceDefaults(
  workspace: EnvironmentProject,
  pickedRuntimeMode: RuntimeMode | null,
) {
  const { environmentId } = workspace;
  const settings = readEnvironmentSettings(environmentId);
  const configured = resolveProjectSettings(settings, workspace.id, workspace);
  const projectSettings =
    configured.settings.defaultThreadEnvMode === null
      ? resolveProjectSettings(
          settings,
          workspace.id,
          workspace,
          await readT3ProjectFile(
            environmentId,
            workspace.workspaceRoot,
            AbortSignal.timeout(PROJECT_FILE_WAIT_MS),
          ),
        )
      : resolveProjectSettings(settings, workspace.id, workspace, null);
  const serverConfig = readEnvironment(environmentId)?.serverConfig;
  const envMode = workspace.isScratch
    ? "local"
    : resolveNewThreadEnvMode({
        projectSettings,
        workspaceRoot: workspace.workspaceRoot,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads:
          readThreadShells().some(
            (thread) => thread.environmentId === environmentId && thread.projectId === workspace.id,
          ) || readUnloadedThreadCount([{ environmentId, id: workspace.id }], []) > 0,
      });
  const { defaultRuntimeMode, newWorktreesStartFromOrigin } = projectSettings.settings;
  const runtimeMode = pickedRuntimeMode ?? defaultRuntimeMode;
  return {
    envMode,
    startFromOrigin: resolveNewDraftStartFromOrigin({ envMode, newWorktreesStartFromOrigin }),
    runtimeMode: clampManagedRuntimeMode(serverConfig?.managedPolicy, runtimeMode) ?? runtimeMode,
  };
}

/**
 * Starts a topic project's main chat, a captain, and opens it. The thread joins the project before
 * its first message, because the server reads the project's context when the turn starts. Resolves
 * to whether the chat started.
 */
export function useStartTopicProjectChat() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const updateProject = useTopicProjectAction(topicProjectCommands.update);
  const releaseThread = useOrchestrationCommand(topicProjectCommands.setThread, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  return async (input: {
    readonly slug: string;
    readonly workspace: EnvironmentProject;
    readonly threadId: ThreadId;
    readonly draftId: DraftId;
    readonly snapshot: ComposerSendSnapshot;
    /** The message as the provider gets it. */
    readonly text: string;
    readonly modelSelection: ModelSelection;
    /** Null when the user kept the workspace's own permissions. */
    readonly runtimeMode: RuntimeMode | null;
  }): Promise<boolean> => {
    const { slug, workspace, threadId, snapshot, modelSelection } = input;
    const { environmentId } = workspace;
    const failureTitle = gt`Could not start the chat`;
    const showFailure = (error: unknown) =>
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    const defaults = await readWorkspaceDefaults(workspace, input.runtimeMode);
    if (defaults.envMode === "worktree") {
      const approval = await ensureWorktreeLayoutApproved({
        environmentId,
        projectId: workspace.id,
        projectTitle: workspace.title,
      });
      if (approval.status === "cancelled") return false;
      if (approval.status === "blocked") {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: failureTitle,
            description: approval.message,
          }),
        );
        return false;
      }
    }

    const uploaded = await settlePromise(() =>
      prepareTurnAttachments({
        environmentId,
        attachments: snapshot.attachments,
        usesAttachmentUploads: (readEnvironment(environmentId)?.serverConfig ?? null) !== null,
        draftTarget: input.draftId,
      }),
    );
    if (uploaded._tag === "Failure") {
      showFailure(squashAtomCommandFailure(uploaded));
      return false;
    }
    const attachments = uploaded.value;
    const attachmentIds = boundAttachmentIds(attachments, snapshot.attachments);

    // Naming the main chat also assigns it, in one write.
    const joined = await updateProject(
      { environmentId, input: { slug, coordinatorThreadId: threadId } },
      failureTitle,
    );
    if (joined === null) return false;

    const title = deriveComposerSendTitle(snapshot, m);
    const createdAt = new Date().toISOString();
    const { runtimeMode, startFromOrigin } = defaults;
    const plainProjectBaseBranch = readWorktreeBaseBranch(workspace);
    const started = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          attachments,
          ...withMessageContext({
            text: input.text,
            context: buildMessageContext({
              ...snapshot,
              attachments: snapshot.attachments.map((attachment, index) => ({
                attachment,
                attachmentId: attachmentIds[index]!,
              })),
            }),
          }),
        },
        modelSelection,
        titleSeed: title,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: workspace.id,
            title,
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            createdAt,
            captain: true,
            captainForProject: true,
          },
          ...(defaults.envMode === "worktree"
            ? {
                prepareWorktree: {
                  projectCwd: workspace.workspaceRoot,
                  ...(plainProjectBaseBranch ? { plainProjectBaseBranch } : {}),
                  ...(startFromOrigin ? { startFromOrigin: true } : {}),
                },
                runSetupScript: true,
              }
            : {}),
        },
        createdAt,
      },
    });
    if (started._tag === "Failure") {
      // Without an answer the thread may exist, and then it belongs in the project.
      if (!isAtomCommandOutcomeUnknown(started)) {
        await releaseThread({ environmentId, input: { slug, threadId, action: "unassign" } });
      }
      if (!isAtomCommandInterrupted(started)) showFailure(squashAtomCommandFailure(started));
      return false;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      // The start screen opens this chat from now on, so Back must not land there.
      replace: true,
    });
    return true;
  };
}
