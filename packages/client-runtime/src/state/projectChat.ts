import { type AuthSessionState, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import {
  resolveNewThreadEnvMode,
  resolveProjectSettings,
  resolveSendEnvMode,
} from "@t3tools/shared/projectSettings";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  asFiledChat,
  canStartProjectChat,
  newChatMessage,
  newWorktreeBase,
  type ProjectChatDraft,
  type ProjectChatMessage,
  type ProjectChatMetadata,
} from "../projectChat.ts";
import { serverConfigForCwd } from "../selectableModels.ts";
import type { EnvironmentProject } from "./models.ts";
import type { createProjectEnvironmentAtoms } from "./projectCommands.ts";
import { isScratchProject } from "./projects.ts";
import { executeAtomQuery, runAtomCommand } from "./runtime.ts";
import { sessionDeniesScope } from "./session.ts";
import type { createVcsEnvironmentAtoms } from "./vcs.ts";

const PROJECT_READ_TIMEOUT_MS = 3_000;

export type NewChatFailure = "read-only" | "no-workspace" | "not-saved";

export type NewChatResult<Attachment> =
  | { readonly kind: "sent"; readonly message: ProjectChatMessage<Attachment> }
  | { readonly kind: "failed"; readonly failure: NewChatFailure };

const failed = (failure: NewChatFailure) => ({ kind: "failed", failure }) as const;

/** Starts a project's chat from what the user wrote on its page. */
export function createProjectChatStarter<Attachment>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly projectEnvironment: Pick<
    ReturnType<typeof createProjectEnvironmentAtoms>,
    "openScratch" | "readFile"
  >;
  readonly vcsEnvironment: Pick<ReturnType<typeof createVcsEnvironmentAtoms>, "readRefs">;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  /** Saves the message to be sent. Rejects when it could not be saved. */
  readonly enqueue: (message: ProjectChatMessage<Attachment>) => Promise<unknown>;
}) {
  const { registry, projectEnvironment, vcsEnvironment } = input;

  async function openScratch(environmentId: EnvironmentId): Promise<EnvironmentProject | null> {
    const scratch = await runAtomCommand(
      registry,
      projectEnvironment.openScratch,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    return scratch._tag === "Success" ? scratch.value : null;
  }

  /** The project's t3.json, or null when it has none or the machine does not answer in time. */
  async function readProjectFile(project: EnvironmentProject) {
    const result = await executeAtomQuery(
      registry,
      projectEnvironment.readFile({
        environmentId: project.environmentId,
        input: {
          cwd: project.workspaceRoot,
          relativePath: T3_PROJECT_FILE_NAME,
          allowMissing: true,
        },
      }),
      { reportFailure: false, signal: AbortSignal.timeout(PROJECT_READ_TIMEOUT_MS) },
    );
    return result._tag !== "Success" || result.value.exists === false || result.value.truncated
      ? null
      : parseT3ProjectFile(result.value.contents);
  }

  /**
   * Starts a chat with the draft's model and attachments, in the folder's default workspace. Nothing
   * asks the user about folders here, so a workspace that cannot be prepared is a failure.
   */
  return async function startNewChat(chat: {
    readonly environmentId: EnvironmentId;
    /** Null when the machine has no folder yet; the chat then runs in its scratch folder. */
    readonly workspace: EnvironmentProject | null;
    readonly workspaceHasThreads: boolean;
    readonly draft: ProjectChatDraft<Attachment>;
    readonly modelSelection: ModelSelection;
    /** The model instead when the chat ends up an ordinary one. */
    readonly ordinaryModelSelection: ModelSelection;
    readonly metadata: ProjectChatMetadata;
    /**
     * Makes the new chat its project's main one before its first message can leave the phone. False
     * starts an ordinary chat. Must not reject.
     */
    readonly fileAsCoordinator: (thread: {
      readonly environmentId: EnvironmentId;
      readonly id: ThreadId;
    }) => Promise<boolean>;
  }): Promise<NewChatResult<Attachment>> {
    const { draft, environmentId, metadata } = chat;
    if (
      sessionDeniesScope(
        registry.get(input.sessionStateAtom(environmentId)),
        AuthOrchestrationOperateScope,
      )
    ) {
      return failed("read-only");
    }
    const project = chat.workspace ?? (await openScratch(environmentId));
    const serverConfig = serverConfigForCwd(
      registry.get(input.serverConfigsAtom).get(environmentId) ?? null,
      project?.workspaceRoot || null,
    );
    if (project === null || serverConfig === null) return failed("no-workspace");
    const isScratch = isScratchProject(project, serverConfig.scratchWorkspaceRoot);
    const projectSettings = resolveProjectSettings(
      serverConfig.settings,
      project.id,
      project,
      isScratch || project.workspaceRoot === "" ? null : await readProjectFile(project),
    );
    const defaultMode = isScratch
      ? "local"
      : resolveNewThreadEnvMode({
          projectSettings,
          workspaceRoot: project.workspaceRoot,
          newProjectsRoot: serverConfig.newProjectsRoot,
          projectHasThreads: chat.workspaceHasThreads,
        });
    // Local chats use whatever is checked out when they start, so only a worktree needs refs.
    const refs =
      defaultMode === "worktree"
        ? await runAtomCommand(
            registry,
            vcsEnvironment.readRefs,
            { environmentId, input: { cwd: project.workspaceRoot } },
            { reportFailure: false, signal: AbortSignal.timeout(PROJECT_READ_TIMEOUT_MS) },
          )
        : null;
    if (refs !== null && refs._tag !== "Success") return failed("no-workspace");
    const isGitRepo = refs?.value.isRepo ?? true;
    const mode = isGitRepo
      ? defaultMode
      : resolveSendEnvMode({
          requestedEnvMode: defaultMode,
          isGitRepo,
          tracksGitRepositories: (project.trackedFolders?.length ?? 0) > 0,
        });
    const message = newChatMessage({
      project,
      workspace: {
        mode,
        branch:
          mode === "worktree" ? (newWorktreeBase(refs?.value.refs ?? [])?.name ?? null) : null,
      },
      isGitRepo,
      settings: projectSettings.settings,
      managedPolicy: serverConfig.managedPolicy,
      draft,
      modelSelection: chat.modelSelection,
      metadata,
    });
    if (!canStartProjectChat(message)) return failed("no-workspace");
    const coordinates = await chat.fileAsCoordinator({ environmentId, id: message.threadId });
    const sent = asFiledChat(message, coordinates, chat.ordinaryModelSelection);
    try {
      await input.enqueue(sent);
    } catch {
      return failed("not-saved");
    }
    return { kind: "sent", message: sent };
  };
}
