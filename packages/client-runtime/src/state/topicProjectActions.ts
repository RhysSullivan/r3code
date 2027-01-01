import { type AuthSessionState, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ResponsibilityUserChange } from "@t3tools/contracts/responsibility";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { TopicProjectDetail } from "@t3tools/contracts/topicProject";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg } from "gt-i18n";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { serverConfigForCwd } from "../selectableModels.ts";
import { projectCaptainFor, topicProjectDraftKey } from "../topicProjectDetails.ts";
import { resolveTopicProjectModel } from "../topicProjectModel.ts";
import { topicProjectErrorMessage } from "../topicProjectResponses.ts";
import {
  indexTopicProjectThreadsById,
  type NewTopicProjectSubmission,
  planTopicProjectMove,
  resolveNewTopicProjectWorkspace,
  type TopicProjectThreadChange,
} from "../topicProjects.ts";
import { type CaptainMove, type CaptainReach, moveTo } from "./captain.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { sessionHasScope } from "./session.ts";
import type { createTopicProjectAtoms } from "./topicProjects.ts";

/** A new chat waits this long to be filed first, so its opening turn has the project's context. */
const ASSIGN_NEW_CHAT_TIMEOUT_MS = 4_000;

type Projects = ReturnType<typeof createTopicProjectAtoms>;
type ThreadIdentity = Pick<EnvironmentThreadShell, "environmentId" | "id">;

/** Makes and changes projects, and tells the user what did not work. */
export function createTopicProjectActions(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly projects: Pick<
    Projects,
    | "arrangeTopicProjects"
    | "projectCoordinatorKeysAtom"
    | "refreshTopicProjects"
    | "runTopicProjectCommand"
    | "topicProjectCommands"
    | "topicProjectsAtom"
  >;
  readonly environmentProjectsAtom: Atom.Atom<ReadonlyArray<EnvironmentProject>>;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly captainReachAtom: Atom.Atom<CaptainReach>;
  /** The model the user last picked for a new chat, once this device has read it. */
  readonly readLastModel: () => Promise<ModelSelection | null>;
  readonly buildModelOptions: Parameters<typeof resolveTopicProjectModel>[0]["buildOptions"];
  /** Puts text into an unsent message, by the key of its draft. */
  readonly setDraftText: (draftKey: string, text: string) => void;
  readonly setThreadCaptain: (
    thread: ThreadIdentity,
    captain: true,
    m: M,
    options: { readonly captainForProject: true },
  ) => Promise<unknown>;
  readonly moveThreadToCaptain: (
    thread: ThreadIdentity,
    move: CaptainMove,
    m: M,
  ) => Promise<unknown>;
  readonly getMessages: () => M | Promise<M>;
  readonly alert: (title: string, message: string) => void;
}) {
  const { registry, getMessages, alert } = input;
  const {
    arrangeTopicProjects,
    projectCoordinatorKeysAtom,
    refreshTopicProjects,
    runTopicProjectCommand,
    topicProjectCommands,
    topicProjectsAtom,
  } = input.projects;

  /** The folder and model a new project's main chat gets, without asking. */
  function readCoordinatorDefaults(environmentId: EnvironmentId, lastUsed: ModelSelection | null) {
    const onMachine = (item: { readonly environmentId: EnvironmentId }) =>
      item.environmentId === environmentId;
    const workspace = resolveNewTopicProjectWorkspace(
      registry
        .get(input.environmentProjectsAtom)
        .filter((project) => onMachine(project) && project.archivedAt == null),
      registry.get(input.threadShellsAtom).filter(onMachine),
    );
    const serverConfig = serverConfigForCwd(
      registry.get(input.serverConfigsAtom).get(environmentId) ?? null,
      workspace?.workspaceRoot || null,
    );
    const { modelSelection } = resolveTopicProjectModel({
      serverConfig,
      defaultModelSelection: serverConfig
        ? resolveProjectSettings(serverConfig.settings, workspace?.id ?? null, workspace).settings
            .defaultModelSelection
        : null,
      workspaceId: workspace?.id ?? null,
      picked: null,
      lastUsed,
      // oxlint-disable-next-line effecttsgo/global-date -- the moment of a click, outside any Effect
      now: Date.now(),
      coordinator: true,
      buildOptions: input.buildModelOptions,
    });
    return {
      // The server picks its own for whatever this phone cannot see.
      ...(workspace === null ? {} : { workspaceProjectId: workspace.id }),
      ...(modelSelection === null ? {} : { modelSelection }),
    };
  }

  /**
   * Makes a project together with its main chat, whose captain gets the user's `context` as their
   * first message or greets them. Resolves to the project, or to why there is none.
   */
  async function createTopicProject(
    environmentId: EnvironmentId,
    { requestId, name, context }: NewTopicProjectSubmission,
  ): Promise<{ readonly project: TopicProjectDetail } | { readonly error: string }> {
    const lastUsed = await input.readLastModel();
    const result = await runTopicProjectCommand(topicProjectCommands.create, environmentId, {
      name,
      startCoordinator: true,
      requestId,
      creationSource: "mobile",
      ...(context === "" ? {} : { context }),
      ...readCoordinatorDefaults(environmentId, lastUsed),
    });
    // Also after a failure: an answer that got lost can still have made the project.
    await refreshTopicProjects([environmentId]);
    if (result._tag === "Failure") {
      return { error: topicProjectErrorMessage(result, await getMessages()) };
    }
    const project = result.value;
    const config = registry.get(input.serverConfigsAtom).get(environmentId);
    if (context !== "" && config?.environment.capabilities.topicProjectContext !== true) {
      // An older server drops the message, so it waits in the chat's composer to be sent there.
      input.setDraftText(
        project.coordinatorThreadId === null
          ? topicProjectDraftKey(environmentId, project.slug)
          : scopedThreadKey(scopeThreadRef(environmentId, project.coordinatorThreadId)),
        context,
      );
    }
    return { project };
  }

  /** Stops at the first failure, so a thread never leaves its project without reaching the new one. */
  async function apply(threadId: ThreadId, changes: ReadonlyArray<TopicProjectThreadChange>) {
    for (const { environmentId, slug, action } of changes) {
      const result = await runTopicProjectCommand(topicProjectCommands.setThread, environmentId, {
        slug,
        payload: { threadId, action },
      });
      if (result._tag === "Failure") return result;
    }
    return null;
  }

  /**
   * Files a thread under a project, or takes it out of every project when `slug` is null. A captain
   * that runs the project takes the thread over, also from a linked machine.
   */
  async function moveThreadToTopicProject(
    thread: EnvironmentThreadShell,
    slug: string | null,
  ): Promise<void> {
    const projects = registry.get(topicProjectsAtom);
    const changes = planTopicProjectMove(projects, thread, slug);
    const m = await getMessages();
    const title = m(msg("Could not move thread"));
    if (
      changes.some(
        ({ environmentId }) =>
          !sessionHasScope(
            registry.get(input.sessionStateAtom(environmentId)),
            AuthOrchestrationOperateScope,
          ),
      )
    ) {
      alert(title, m(msg("This connection cannot change projects.")));
      return;
    }
    const failure = await apply(thread.id, changes);
    if (failure) alert(title, topicProjectErrorMessage(failure, m));
    await refreshTopicProjects(changes.map(({ environmentId }) => environmentId));
    const project = projects.find((candidate) => candidate.slug === slug);
    if (failure || project === undefined) return;
    const captain = projectCaptainFor(
      project,
      thread,
      indexTopicProjectThreadsById(registry.get(input.threadShellsAtom)),
      registry.get(input.captainReachAtom),
    );
    if (captain) await input.moveThreadToCaptain(thread, moveTo(captain, thread), m);
  }

  const nameCoordinator = (thread: ThreadIdentity, slug: string, signal?: AbortSignal) =>
    runTopicProjectCommand(
      topicProjectCommands.update,
      thread.environmentId,
      { slug, payload: { coordinatorThreadId: thread.id } },
      signal,
    );

  /**
   * Files a chat that is about to start as its project's main one. False when it could not be; the
   * chat starts regardless.
   */
  async function fileProjectCoordinator(thread: ThreadIdentity, slug: string): Promise<boolean> {
    const result = await nameCoordinator(
      thread,
      slug,
      AbortSignal.timeout(ASSIGN_NEW_CHAT_TIMEOUT_MS),
    );
    void refreshTopicProjects([thread.environmentId]);
    return result._tag === "Success";
  }

  /** Makes a chat the captain of its project, and its main chat where it is not yet. */
  async function enableCoordinatorMode(thread: ThreadIdentity, slug: string): Promise<void> {
    const m = await getMessages();
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (!registry.get(projectCoordinatorKeysAtom).has(key)) {
      const result = await nameCoordinator(thread, slug);
      if (result._tag === "Failure") {
        alert(m(msg("Could not enable coordinator mode")), topicProjectErrorMessage(result, m));
        return;
      }
      await refreshTopicProjects([thread.environmentId]);
    }
    await input.setThreadCaptain(thread, true, m, { captainForProject: true });
  }

  /** Moves a project, or changes what it shows under, saying so when no machine could save it. */
  async function arrangeTopicProject(
    change: (arrange: typeof arrangeTopicProjects) => Promise<boolean>,
  ): Promise<void> {
    if (await change(arrangeTopicProjects)) return;
    const m = await getMessages();
    alert(m(msg("Could not move the project")), m(msg("Check the connection and try again.")));
  }

  /** Changes a project's list by hand. Says so when that did not work. */
  async function changeProjectResponsibility(
    environmentId: EnvironmentId,
    slug: string,
    change: ResponsibilityUserChange,
  ): Promise<void> {
    const result = await runTopicProjectCommand(
      topicProjectCommands.changeResponsibility,
      environmentId,
      { slug, payload: change },
    );
    if (result._tag === "Failure") {
      const m = await getMessages();
      alert(m(msg("Could not change the list")), topicProjectErrorMessage(result, m));
    }
    await refreshTopicProjects([environmentId]);
  }

  return {
    createTopicProject,
    moveThreadToTopicProject,
    fileProjectCoordinator,
    enableCoordinatorMode,
    arrangeTopicProject,
    changeProjectResponsibility,
  };
}
