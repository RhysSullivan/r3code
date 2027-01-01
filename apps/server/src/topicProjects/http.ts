import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as TopicProjectCoordinator from "./TopicProjectCoordinator.ts";
import * as TopicProjectResponsibilities from "./TopicProjectResponsibilities.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import * as TopicProjectWorkDone from "./TopicProjectWorkDone.ts";
import { changeActivity, markSeen } from "./workDone.ts";

const authorize = Effect.fnUntraced(function* (endpoint: string, scope: AuthEnvironmentScope) {
  yield* annotateEnvironmentRequest(endpoint);
  yield* requireEnvironmentScope(scope);
});

const storageFailed = {
  TopicProjectStorageError: (error: TopicProjectStore.TopicProjectStorageError) =>
    failEnvironmentInternal("internal_error", error),
};

const startFailed = {
  ...storageFailed,
  TopicProjectCoordinatorUnavailableError: (
    error: TopicProjectCoordinator.TopicProjectCoordinatorUnavailableError,
  ) => failEnvironmentInvalidRequest("invalid_command", error.message),
  TopicProjectCoordinatorStartError: (
    error: TopicProjectCoordinator.TopicProjectCoordinatorStartError,
  ) =>
    failEnvironmentInternal("internal_error", error, userFacingDispatchErrorMessage(error.cause)),
};

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "topicProjects",
  Effect.fnUntraced(function* (handlers) {
    const store = yield* TopicProjectStore.TopicProjectStore;
    const coordinator = yield* TopicProjectCoordinator.TopicProjectCoordinator;
    const threads = yield* ThreadManagementService.ThreadManagementService;

    // Changing a project steers every agent in it, so writes need the scope that prompts them.
    return handlers
      .handle(
        "list",
        Effect.fn("environment.topicProjects.list")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationReadScope);
          const projects = yield* store.list.pipe(Effect.catchTags(storageFailed));
          return {
            order: yield* store.order.pipe(Effect.catchTags(storageFailed)),
            nesting: yield* store.nesting.pipe(Effect.catchTags(storageFailed)),
            projects: projects.map(({ summary }) => ({
              ...summary,
              suggestedThreadIds: [],
              effectiveThreadIds: summary.threadIds,
            })),
          };
        }),
      )
      .handle(
        "reorder",
        Effect.fn("environment.topicProjects.reorder")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return yield* store.reorder(args.payload).pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "nest",
        Effect.fn("environment.topicProjects.nest")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return yield* store.nest(args.payload).pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "create",
        Effect.fn("environment.topicProjects.create")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          const { payload } = args;
          return payload.startCoordinator === true
            ? yield* coordinator.start(payload).pipe(Effect.catchTags(startFailed))
            : yield* store.create(payload).pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "get",
        Effect.fn("environment.topicProjects.get")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationReadScope);
          return yield* store.get(args.params.slug).pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "update",
        Effect.fn("environment.topicProjects.update")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return yield* TopicProjectCoordinator.updateTopicProject(
            args.params.slug,
            args.payload,
          ).pipe(
            Effect.provideService(TopicProjectStore.TopicProjectStore, store),
            Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
            Effect.catchTags(storageFailed),
          );
        }),
      )
      .handle(
        "remove",
        Effect.fn("environment.topicProjects.remove")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return yield* store.remove(args.params.slug).pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "writeInstructions",
        Effect.fn("environment.topicProjects.writeInstructions")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return yield* store
            .writeInstructions(args.params.slug, args.payload)
            .pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "writeMemory",
        Effect.fn("environment.topicProjects.writeMemory")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return yield* store
            .writeMemory(args.params.slug, args.payload)
            .pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "readDoc",
        Effect.fn("environment.topicProjects.readDoc")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationReadScope);
          const { slug, kind, fileName } = args.params;
          return yield* store.readDoc(slug, kind, fileName).pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "writeDoc",
        Effect.fn("environment.topicProjects.writeDoc")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return yield* store
            .writeDoc(args.params.slug, args.payload)
            .pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "removeDoc",
        Effect.fn("environment.topicProjects.removeDoc")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          const kbStats = yield* store
            .removeDoc(args.params.slug, args.params.fileName)
            .pipe(Effect.catchTags(storageFailed));
          return { kbStats };
        }),
      )
      .handle(
        "search",
        Effect.fn("environment.topicProjects.search")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationReadScope);
          return yield* store
            .search(args.params.slug, args.payload)
            .pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "setThread",
        Effect.fn("environment.topicProjects.setThread")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          const change =
            args.payload.action === "assign" ? store.assignThread : store.unassignThread;
          return yield* change(args.params.slug, args.payload.threadId).pipe(
            Effect.catchTags(storageFailed),
          );
        }),
      )
      .handle(
        "responsibilities",
        Effect.fn("environment.topicProjects.responsibilities")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationReadScope);
          const { entries } = yield* store
            .responsibilities(args.params.slug)
            .pipe(Effect.catchTags(storageFailed));
          return { responsibilities: entries };
        }),
      )
      .handle(
        "changeResponsibility",
        Effect.fn("environment.topicProjects.changeResponsibility")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          const { entries } = yield* TopicProjectResponsibilities.changeByUser(
            threads,
            args.params.slug,
            args.payload,
          ).pipe(
            Effect.provideService(TopicProjectStore.TopicProjectStore, store),
            Effect.catchTags(storageFailed),
          );
          return { responsibilities: entries };
        }),
      )
      .handle(
        "workDone",
        Effect.fn("environment.topicProjects.workDone")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationReadScope);
          return yield* TopicProjectWorkDone.readPage(threads, args.params.slug, args.query).pipe(
            Effect.provideService(TopicProjectStore.TopicProjectStore, store),
            Effect.catchTags(storageFailed),
          );
        }),
      )
      .handle(
        "seeWorkDone",
        Effect.fn("environment.topicProjects.seeWorkDone")(function* (args) {
          yield* authorize(args.endpoint.identifier, AuthOrchestrationOperateScope);
          yield* store
            .changeWorkDone(args.params.slug, (state) =>
              Effect.succeed([markSeen(state, args.payload.seenAt), undefined] as const),
            )
            .pipe(Effect.catchTags(storageFailed));
        }),
      )
      .handle(
        "changeActivity",
        Effect.fn("environment.topicProjects.changeActivity")(function* ({
          endpoint,
          params,
          payload,
        }) {
          yield* authorize(endpoint.identifier, AuthOrchestrationOperateScope);
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* Effect.gen(function* () {
            // Older apps still name entries of the list, which no longer hold questions.
            if (payload.workDone.length > 0) {
              yield* store.changeWorkDone(params.slug, (state) =>
                Effect.succeed([changeActivity(state, payload, at), undefined] as const),
              );
            }
          }).pipe(Effect.catchTags(storageFailed));
        }),
      );
  }),
);
