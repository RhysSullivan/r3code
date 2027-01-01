import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import {
  NEW_TOPIC_PROJECT_NAME,
  PRIMARY_WORKSPACE_FOLDER,
  type TopicProjectDetail,
  type TopicProjectExistsError,
  type TopicProjectNotFoundError,
  type TopicProjectStartRequest,
  type TopicProjectUpdateRequest,
} from "@t3tools/contracts/topicProject";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  firstListedModel,
  replaceHiddenModel,
  projectCoordinatorDefaultModel,
} from "@t3tools/shared/listedModels";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { projectKickoffMessage } from "../orchestration-v2/captain.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";

/** Nothing on this machine can run the project's chat as asked. The user can fix it. */
export class TopicProjectCoordinatorUnavailableError extends Schema.TaggedError<TopicProjectCoordinatorUnavailableError>()(
  "TopicProjectCoordinatorUnavailableError",
  { reason: Schema.Literals(["no_workspace", "unknown_workspace", "no_model"]) },
) {
  override get message(): string {
    switch (this.reason) {
      case "no_workspace":
        return "This machine has no folder to work in yet.";
      case "unknown_workspace":
        return "The folder for this project's chat no longer exists.";
      case "no_model":
        return "No model is available on this machine. Set up a provider first.";
    }
  }
}

export class TopicProjectCoordinatorStartError extends Schema.TaggedError<TopicProjectCoordinatorStartError>()(
  "TopicProjectCoordinatorStartError",
  {
    operation: Schema.Literals(["read-workspaces", "read-settings", "launch-thread"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Starting the project's chat failed during ${this.operation}.`;
  }
}

type StoreError =
  | TopicProjectNotFoundError
  | TopicProjectExistsError
  | TopicProjectStore.TopicProjectStorageError;

/** A project's main chat: a captain that runs the project's work. */
export class TopicProjectCoordinator extends Context.Service<
  TopicProjectCoordinator,
  {
    /**
     * Creates a project with its main chat, which acts on the user's `context` or greets them
     * without being asked. Leaves neither behind when the chat cannot be made.
     */
    readonly start: (
      input: TopicProjectStartRequest,
    ) => Effect.Effect<
      TopicProjectDetail,
      StoreError | TopicProjectCoordinatorUnavailableError | TopicProjectCoordinatorStartError
    >;
  }
>()("t3/topicProjects/TopicProjectCoordinator") {}

const folderName = (path: string) => path.split(/[\\/]/u).findLast(Boolean)?.toLowerCase();

const pickWorkspace = (workspaces: ReadonlyArray<OrchestrationProjectShell>) =>
  workspaces.find(({ workspaceRoot }) => folderName(workspaceRoot) === PRIMARY_WORKSPACE_FOLDER) ??
  workspaces[0];

const make = Effect.gen(function* () {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const requestLock = yield* KeyedLock.make<string>();
  const startedSlugs = new Map<string, string>();

  const failedTo = (operation: TopicProjectCoordinatorStartError["operation"]) =>
    Effect.mapError(
      (cause: unknown) => new TopicProjectCoordinatorStartError({ operation, cause }),
    );

  const resolveWorkspace = Effect.fn("TopicProjectCoordinator.resolveWorkspace")(function* (
    requested: TopicProjectStartRequest["workspaceProjectId"],
  ) {
    const workspaces = (yield* projects
      .listShells(requested === undefined ? undefined : { projectIds: [requested] })
      .pipe(failedTo("read-workspaces"))).filter(
      ({ archivedAt }) => requested !== undefined || archivedAt == null,
    );
    const workspace = pickWorkspace(workspaces);
    if (workspace !== undefined) return workspace;
    return yield* new TopicProjectCoordinatorUnavailableError({
      reason: requested === undefined ? "no_workspace" : "unknown_workspace",
    });
  });

  const defaultModel = Effect.fn("TopicProjectCoordinator.defaultModel")(function* (
    workspace: OrchestrationProjectShell,
  ): Effect.fn.Return<
    ModelSelection,
    TopicProjectCoordinatorUnavailableError | TopicProjectCoordinatorStartError
  > {
    const { settings } = resolveProjectSettings(
      yield* serverSettings.getSettings.pipe(failedTo("read-settings")),
      workspace.id,
      workspace,
    );
    const source = {
      settings,
      providers: yield* providerRegistry.getProviders,
      managedPolicy: serverSettings.managedPolicy,
    };
    const { selection } = resolveNewThreadModelSelection({
      ...source,
      defaultSelection:
        projectCoordinatorDefaultModel(
          source,
          workspace.id,
          settings.defaultModelSelection?.instanceId ?? null,
        ) ?? replaceHiddenModel(source, workspace.id, settings.defaultModelSelection),
      fallbackSelection: replaceHiddenModel(source, workspace.id, settings.fallbackModelSelection),
      projectId: workspace.id,
      now: yield* Clock.currentTimeMillis,
    });
    const model = selection ?? firstListedModel(source, workspace.id, null);
    if (model !== null) return model;
    return yield* new TopicProjectCoordinatorUnavailableError({ reason: "no_model" });
  });

  const greet = (project: TopicProjectDetail, threadId: ThreadId, named: boolean) =>
    threads
      .dispatch(
        projectKickoffMessage(
          {
            commandId: CommandId.make(`server:project-kickoff:${threadId}`),
            threadId,
            messageId: MessageId.make(`message:project-kickoff:${threadId}`),
          },
          { slug: project.slug, name: project.name, summary: project.summary, named },
        ),
      )
      .pipe(
        // The chat works without its greeting: the user can still write first.
        Effect.catch((cause) =>
          Effect.logWarning("a new project's captain could not greet the user", {
            threadId,
            cause,
          }),
        ),
      );

  const startNew = Effect.fn("TopicProjectCoordinator.startNew")(
    function* ({
      startCoordinator: _,
      requestId,
      context = "",
      creationSource = "web",
      workspaceProjectId,
      modelSelection: requestedModel,
      runtimeMode: requestedRuntimeMode = "full-access",
      interactionMode = DEFAULT_PROVIDER_INTERACTION_MODE,
      name: requestedName = "",
      ...fields
    }: TopicProjectStartRequest) {
      const chosenName = requestedName.trim();
      const name = chosenName || NEW_TOPIC_PROJECT_NAME;
      // Clients from before the form send the placeholder as the name.
      const named =
        chosenName !== "" && (requestId !== undefined || name !== NEW_TOPIC_PROJECT_NAME);
      const hasContext = context.trim() !== "";
      const workspace = yield* resolveWorkspace(workspaceProjectId);
      const modelSelection = requestedModel ?? (yield* defaultModel(workspace));
      const id = yield* randomUuidV4;
      const { slug } = yield* store.create({
        ...fields,
        name,
        // Every unnamed project has the same name, and clients join projects by slug across machines.
        ...(fields.slug === undefined && !named ? { slug: `new-project-${id.slice(0, 8)}` } : {}),
      });
      const threadId = ThreadId.make(id);
      const project = yield* Effect.gen(function* () {
        // The first turn reads the project's context, so the project knows its chat before then.
        const updated = yield* store.update(slug, { coordinatorThreadId: threadId });
        yield* threadLaunch
          .launch({
            commandId: CommandId.make(`server:project-coordinator:${threadId}`),
            threadId,
            projectId: workspace.id,
            title: name,
            modelSelection,
            runtimeMode:
              clampManagedRuntimeMode(serverSettings.managedPolicy, requestedRuntimeMode) ??
              requestedRuntimeMode,
            interactionMode,
            captain: true,
            captainForProject: true,
            workspaceStrategy: { type: "root" },
            createdBy: "user",
            ...(hasContext
              ? { creationSource, initialMessage: { text: context, attachments: [] } }
              : { creationSource: "server" }),
          })
          .pipe(failedTo("launch-thread"));
        return updated;
      }).pipe(
        Effect.tapError(() =>
          // The launch can fail after it made the chat, which would then work for no project.
          threads
            .dispatch({
              type: "thread.delete",
              commandId: CommandId.make(`server:project-coordinator-undo:${threadId}`),
              threadId,
            })
            .pipe(Effect.ignore, Effect.andThen(store.remove(slug)), Effect.ignore({ log: true })),
        ),
      );
      if (!hasContext) yield* greet(project, threadId, named);
      return project;
    },
    // A client that gives up waiting must not leave a project without its chat.
    Effect.uninterruptible,
  );

  const start: TopicProjectCoordinator["Service"]["start"] = (input) => {
    const { requestId } = input;
    if (requestId === undefined) return startNew(input);
    return requestLock.withLock(
      requestId,
      Effect.gen(function* () {
        const slug = startedSlugs.get(requestId);
        if (slug !== undefined) return yield* store.get(slug);
        const project = yield* startNew(input);
        startedSlugs.set(requestId, project.slug);
        return project;
      }).pipe(Effect.uninterruptible),
    );
  };

  return TopicProjectCoordinator.of({ start });
});

export const layer = Layer.effect(TopicProjectCoordinator, make);

/**
 * Updates a project's fields. Its main chat carries the project's name until someone titles the
 * chat, so a new name reaches it too.
 */
export const updateTopicProject = Effect.fn("TopicProjectCoordinator.updateTopicProject")(
  function* (slug: string, fields: TopicProjectUpdateRequest) {
    const store = yield* TopicProjectStore.TopicProjectStore;
    if (fields.name === undefined) return yield* store.update(slug, fields);
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { name: previousName } = yield* store.get(slug);
    const project = yield* store.update(slug, fields);
    const { coordinatorThreadId: threadId, name: title } = project;
    if (threadId === null || title === previousName) return project;
    yield* Effect.gen(function* () {
      const chat = yield* threads.getThreadShell(threadId);
      if (chat === null || chat.deletedAt !== null || chat.title !== previousName) return;
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`server:project-renamed:${threadId}:${project.updatedAt}`),
        threadId,
        title,
      });
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("renaming a project's chat with it failed", { threadId, cause }),
      ),
    );
    return project;
  },
);
