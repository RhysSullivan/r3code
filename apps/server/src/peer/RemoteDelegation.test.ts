import * as NodeOS from "node:os";
import * as DocumentText from "../provider/DocumentText.ts";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import {
  CommandId,
  type EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RuntimeRequestId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpThreadReadInput } from "@t3tools/contracts/orchestratorMcp";
import type { Project } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it, vi } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SqlClient from "effect/sql/SqlClient";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { PlanRoom, PlanRoomProxy } from "../mcp/planRoom.ts";
import * as LinkedFiles from "./LinkedFiles.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as RemoteDelegation from "./RemoteDelegation.ts";

// The laptop's agent delegates a task to the box through a link. The box is
// its real /mcp behind real OAuth, with one thread the test finishes; the
// laptop is its real orchestrator and toolkits. The parent here wakes as it
// would for a local child.

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", { runScopedThreadWait: true });
/** The box on a version whose thread waits name the thread's latest answer, whoever sent it. */
const olderBox = descriptorOf("environment-box", "Box");
const boxProject = ProjectId.make("project:box");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };

type LaunchedWith = Pick<
  ThreadLaunch.ThreadLaunchInput,
  "modelSelection" | "runtimeMode" | "interactionMode" | "workspaceStrategy"
>;

/** The thread the box launches for the task, which the test finishes. */
interface TimelineEntry {
  readonly id: TurnItemId;
  readonly runId: RunId;
  readonly text: string;
  readonly type: "assistant_message" | "error";
}

interface BoxThread {
  readonly timeline: Ref.Ref<ReadonlyArray<TimelineEntry> | null>;
  readonly pageSize: Ref.Ref<number>;
  readonly holdRefill: Ref.Ref<boolean>;
  readonly beforeNextPage: Ref.Ref<Effect.Effect<void>>;
  readonly launched: Ref.Ref<ThreadId | null>;
  /** The link session that launched it, as the box stamps it. */
  readonly linkOrigin: Ref.Ref<{ readonly sessionId: string; readonly label: string } | null>;
  /** The parent the launch names, so the thread there can link back to it. */
  readonly delegatedFrom: Ref.Ref<ThreadLaunch.ThreadLaunchInput["delegatedFrom"] | null>;
  /** The model and modes it was launched with. */
  readonly launchedWith: Ref.Ref<LaunchedWith | null>;
  readonly launchedIn: Ref.Ref<ProjectId | null>;
  /** The first message the thread there was launched with. */
  readonly message: Ref.Ref<string | null>;
  readonly status: Ref.Ref<OrchestrationV2Run["status"]>;
  readonly reply: Ref.Ref<string | null>;
  readonly error: Ref.Ref<string | null>;
  /** A later run's reply, after the task's own, as a follow-up message would leave. */
  readonly laterReply: Ref.Ref<string | null>;
  /** The reply of the wake for the later run's delegated work. */
  readonly nestedReply: Ref.Ref<string | null>;
  /** The run the box names as that wake's answer, and the reply's run. */
  readonly nestedRunId: Ref.Ref<RunId>;
  /** The model the provider there reported running the task's run. */
  readonly executedModel: Ref.Ref<string | null>;
  /** The run each wait asked for, in order. */
  readonly waitedFor: Ref.Ref<ReadonlyArray<RunId | undefined>>;
  readonly firstWait: Deferred.Deferred<number>;
  /** The thread's run ends with a task of its own still running, whose result wakes it again. */
  readonly nested: Ref.Ref<boolean>;
  /** Completed once a wait there blocks on that task. */
  readonly nestedWaiting: Deferred.Deferred<void>;
  /** That task settled and the run it woke answered, with `laterReply`. */
  readonly nestedSettled: Deferred.Deferred<void>;
  /** Waiting there fails with this, as a thread deleted there does. */
  readonly gone: Ref.Ref<boolean>;
  readonly interrupted: Ref.Ref<number>;
  /** What each interrupt or stop there did, once per command id. */
  readonly stops: Ref.Ref<ReadonlyArray<"interrupt" | "thread.stop" | "delegated-tasks">>;
  /** The launch starts no run, as one recorded before its run was kept. */
  readonly runless: Ref.Ref<boolean>;
  /** Completed on the first interrupt there. */
  readonly interruptedOnce: Deferred.Deferred<void>;
  readonly finished: Deferred.Deferred<void>;
  /** Ends the later run a message sent there started, for a wait pinned to it. */
  readonly laterFinished: Deferred.Deferred<void>;
  /** The later run fails because the thread there has background work. */
  readonly laterRefused: Ref.Ref<boolean>;
  /** The task the later run is for its thread's own parent there. */
  readonly laterTaskId: Ref.Ref<NodeId | undefined>;
  readonly readStarted: Deferred.Deferred<void>;
  readonly releaseRead: Deferred.Deferred<void>;
  /** Messages sent to the thread there after its launch, each starting a later run. */
  readonly sent: Ref.Ref<ReadonlyArray<string>>;
  readonly queuedStarted: Deferred.Deferred<"started" | "promoted">;
  /** Runs as the launch there is answered, before the laptop hears back. */
  readonly afterLaunch: Ref.Ref<Effect.Effect<void>>;
  /** Once set, the box's thread calls go to this real orchestration. */
  readonly real: Ref.Ref<ThreadManagement.ThreadManagementService["Service"] | null>;
}

const makeBoxThread = Effect.gen(function* () {
  return {
    timeline: yield* Ref.make<ReadonlyArray<TimelineEntry> | null>(null),
    pageSize: yield* Ref.make(1),
    holdRefill: yield* Ref.make(false),
    beforeNextPage: yield* Ref.make<Effect.Effect<void>>(Effect.void),
    launched: yield* Ref.make<ThreadId | null>(null),
    linkOrigin: yield* Ref.make<{ readonly sessionId: string; readonly label: string } | null>(
      null,
    ),
    delegatedFrom: yield* Ref.make<ThreadLaunch.ThreadLaunchInput["delegatedFrom"] | null>(null),
    launchedWith: yield* Ref.make<LaunchedWith | null>(null),
    launchedIn: yield* Ref.make<ProjectId | null>(null),
    message: yield* Ref.make<string | null>(null),
    status: yield* Ref.make<OrchestrationV2Run["status"]>("running"),
    reply: yield* Ref.make<string | null>("Working…"),
    error: yield* Ref.make<string | null>(null),
    laterReply: yield* Ref.make<string | null>(null),
    nestedReply: yield* Ref.make<string | null>(null),
    nestedRunId: yield* Ref.make(boxWakeRunId),
    executedModel: yield* Ref.make<string | null>(null),
    waitedFor: yield* Ref.make<ReadonlyArray<RunId | undefined>>([]),
    firstWait: yield* Deferred.make<number>(),
    nested: yield* Ref.make(false),
    nestedWaiting: yield* Deferred.make<void>(),
    nestedSettled: yield* Deferred.make<void>(),
    gone: yield* Ref.make(false),
    interrupted: yield* Ref.make(0),
    stops: yield* Ref.make<ReadonlyArray<"interrupt" | "thread.stop" | "delegated-tasks">>([]),
    runless: yield* Ref.make(false),
    interruptedOnce: yield* Deferred.make<void>(),
    finished: yield* Deferred.make<void>(),
    laterFinished: yield* Deferred.make<void>(),
    laterRefused: yield* Ref.make(false),
    laterTaskId: yield* Ref.make<NodeId | undefined>(undefined),
    readStarted: yield* Deferred.make<void>(),
    releaseRead: yield* Deferred.make<void>(),
    sent: yield* Ref.make<ReadonlyArray<string>>([]),
    queuedStarted: yield* Deferred.make<"started" | "promoted">(),
    afterLaunch: yield* Ref.make<Effect.Effect<void>>(Effect.void),
    real: yield* Ref.make<ThreadManagement.ThreadManagementService["Service"] | null>(null),
  } satisfies BoxThread;
});

const boxRepository = {
  canonicalKey: "github.com/acme/app",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "git@github.com:acme/app.git",
  },
} as const;

/** A plain folder that both machines have, with one repository in it. */
const plainFolder = `${NodeOS.tmpdir()}/t3-remote-delegation-${process.pid}`;
const makePlainFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* Effect.acquireRelease(
    fs.makeDirectory(`${plainFolder}/tool-kit/.git`, { recursive: true }),
    () => fs.remove(plainFolder, { recursive: true }).pipe(Effect.ignore),
  );
  yield* fs.makeDirectory(`${plainFolder}/notes`);
}).pipe(Effect.provide(NodeServices.layer));

/** The box's projects: more than a page, with an archived clone first and this repository's last. */
const boxProjects: ReadonlyArray<Project> = [
  {
    id: ProjectId.make("project:box-archived"),
    title: "old app",
    workspaceRoot: "/srv/old-app",
    repositoryIdentity: boxRepository,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    archivedAt: "2026-10-01T00:00:00.000Z",
    deletedAt: null,
  },
  ...Array.from({ length: 120 }, (_, index) => ({
    id: ProjectId.make(`project:box-other-${index}`),
    title: `other ${index}`,
    workspaceRoot: index === 7 ? plainFolder : `/srv/other-${index}`,
    ...(index === 7
      ? {
          trackedFolders: ["tool-kit", "notes"].map((name) => ({
            path: `${plainFolder}/${name}`,
            name,
          })),
        }
      : {}),
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    deletedAt: null,
  })),
  {
    id: boxProject,
    title: "app",
    workspaceRoot: "/srv/app",
    repositoryIdentity: boxRepository,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    deletedAt: null,
  },
];

interface BoxOptions {
  /** Instead of its one Claude. */
  readonly providers?: ReadonlyArray<ServerProvider>;
  /** Switched off in the box's project, which only a launch there tells. */
  readonly refuses?: ProviderInstanceId | undefined;
  readonly defaultThreadEnvMode?: "local" | "worktree";
  readonly workspaceRoot?: string;
  /** Receives the box's own orchestration, which holds the claims it lists. */
  readonly core?: Ref.Ref<Orchestrator.OrchestratorV2["Service"] | null>;
}

const serveBox = (thread: BoxThread, options?: BoxOptions) =>
  servePeer(box, boxToolkitLayer(thread, options)).pipe(
    Effect.tap((peer) =>
      options?.defaultThreadEnvMode === undefined
        ? Effect.void
        : peer.settings.updateSettings({ defaultThreadEnvMode: options.defaultThreadEnvMode }),
    ),
  );

const boxRunId = RunId.make("run:box");
const boxLaterRunId = RunId.make("run:box-later");
const boxQueuedRunId = RunId.make("run:box-queued");
const boxWakeRunId = RunId.make("run:box-wake");
const continuationOf = (runId: RunId) => RunId.make(`${runId}:restarted`);

const boxToolkitLayer = (thread: BoxThread, options?: BoxOptions) => {
  const workspaceRoot = options?.workspaceRoot;
  const projects =
    workspaceRoot === undefined
      ? boxProjects
      : boxProjects.map((project) =>
          project.id === boxProject ? { ...project, workspaceRoot } : project,
        );
  const runId = boxRunId;
  const interrupts = new Set<string>();
  const shellOf = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if ((yield* Ref.get(thread.launched)) !== threadId) return null;
      const linkOrigin = yield* Ref.get(thread.linkOrigin);
      return {
        ...liveThreadShell(threadId, { runtimeMode: "full-access" }),
        projectId: (yield* Ref.get(thread.launchedIn)) ?? boxProject,
        ...(linkOrigin === null ? {} : { linkOrigin }),
      };
    });
  const runOf = (
    status: OrchestrationV2Run["status"],
    id: RunId = runId,
    ordinal = 1,
    userMessageId: MessageId = MessageId.make(`msg:${id}`),
  ): OrchestrationV2Run => ({
    id,
    threadId: ThreadId.make("thread:box"),
    ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId,
    rootNodeId: null,
    activeAttemptId: RunAttemptId.make("attempt:box"),
    status,
    requestedAt: DateTime.makeUnsafe(0),
    startedAt: DateTime.makeUnsafe(0),
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  });
  const providerTurnOf = (model: string): OrchestrationV2ProviderTurn => ({
    id: ProviderTurnId.make("turn:box"),
    providerThreadId: ProviderThreadId.make("provider-thread:box"),
    nodeId: NodeId.make("node:box"),
    runAttemptId: RunAttemptId.make("attempt:box"),
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe(0),
    completedAt: DateTime.makeUnsafe(0),
    model,
  });
  const projectionOf = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* shellOf(threadId);
      if (shell === null) return null;
      const status = yield* Ref.get(thread.status);
      const runless = yield* Ref.get(thread.runless);
      const model = yield* Ref.get(thread.executedModel);
      const sent = yield* Ref.get(thread.sent);
      const laterEnded = yield* Deferred.isDone(thread.laterFinished);
      return {
        ...idleThreadProjection(shell),
        runs: runless
          ? []
          : [
              runOf(status),
              ...(sent.length === 0
                ? []
                : [runOf(laterEnded ? "completed" : "running", boxLaterRunId, 2)]),
            ],
        providerTurns: model === null ? [] : [providerTurnOf(model)],
        turnItems: (yield* Ref.get(thread.laterRefused))
          ? [
              {
                id: TurnItemId.make("item:refusal"),
                threadId,
                runId: boxLaterRunId,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "failed" as const,
                title: null,
                startedAt: DateTime.makeUnsafe(0),
                completedAt: DateTime.makeUnsafe(0),
                updatedAt: DateTime.makeUnsafe(0),
                type: "error" as const,
                failure: {
                  class: "provider_error" as const,
                  message: "Claude has background work.",
                  code: ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
                  retryable: null,
                },
              },
            ]
          : [],
      };
    });
  const requireThreadRecords = (threadId: ThreadId) =>
    projectionOf(threadId).pipe(
      Effect.filterOrFail(
        (projection): projection is NonNullable<typeof projection> => projection !== null,
        () => new Orchestrator.OrchestratorProjectionError({ threadId }),
      ),
    );
  const requireProjectThreadRecords = (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
  }) =>
    projectionOf(input.threadId).pipe(
      Effect.filterOrFail(
        (projection): projection is NonNullable<typeof projection> => projection !== null,
        () =>
          new ThreadManagement.ThreadManagementThreadNotFoundError({
            projectId: input.projectId,
            threadId: input.threadId,
          }),
      ),
    );
  // One record per command id, as its receipt replays a repeat.
  const recordStop = (commandId: string, kind: "interrupt" | "thread.stop" | "delegated-tasks") =>
    Effect.gen(function* () {
      if (interrupts.has(`${kind}:${commandId}`)) return;
      interrupts.add(`${kind}:${commandId}`);
      yield* Ref.update(thread.stops, (seen) => [...seen, kind]);
      if (kind !== "delegated-tasks") {
        yield* Ref.update(thread.interrupted, (count) => count + 1);
        yield* Deferred.succeed(thread.interruptedOnce, undefined);
      }
    });
  type Threads = ThreadManagement.ThreadManagementService["Service"];
  // Once `thread.real` is set, each call goes to that orchestration instead of the fakes below.
  const there = <A, E, B, F>(
    fake: Effect.Effect<A, E>,
    real: (threads: Threads) => Effect.Effect<B, F>,
  ) =>
    Ref.get(thread.real).pipe(
      Effect.flatMap((threads): Effect.Effect<A | B, E | F> =>
        threads === null ? fake : real(threads),
      ),
    );
  let queuedStartSeen = false;
  const mocked = {
    getThreadShell: shellOf,
    getProjectThreadRecords: (input) => requireProjectThreadRecords(input),
    getThreadRecords: (threadId) => requireThreadRecords(threadId),
    getRunCount: (threadId) =>
      requireThreadRecords(threadId).pipe(Effect.map((projection) => projection.runs.length)),
    waitForThread: (input) =>
      Effect.gen(function* () {
        yield* Ref.update(thread.waitedFor, (seen) => [...seen, input.runId]);
        yield* Deferred.succeed(thread.firstWait, input.timeoutMs);
        // A thread with no run has nothing to wait for.
        if (yield* Ref.get(thread.runless)) {
          return { threadId: input.threadId, run: null, timedOut: false };
        }
        if (yield* Ref.get(thread.gone)) {
          return yield* new ThreadManagement.ThreadManagementThreadNotFoundError({
            projectId: boxProject,
            threadId: input.threadId,
          });
        }
        // The queued run's own task stays open while the follow-up ahead of it settles.
        if (input.runId === boxQueuedRunId) {
          if ((yield* Deferred.await(thread.queuedStarted)) === "promoted") {
            yield* Deferred.await(thread.laterFinished);
            return {
              threadId: input.threadId,
              run: runOf("completed", boxLaterRunId),
              timedOut: false,
            };
          }
          if (queuedStartSeen) return yield* Effect.never;
          queuedStartSeen = true;
          return {
            threadId: input.threadId,
            run: runOf("running", boxQueuedRunId),
            timedOut: true,
          };
        }
        if (input.runId === boxLaterRunId) {
          const laterDone = yield* Deferred.await(thread.laterFinished).pipe(
            Effect.timeoutOption(input.timeoutMs),
          );
          // As the box does, the run's own task holds the wait; a message queued behind does not.
          if (
            Option.isSome(laterDone) &&
            input.untilDelegatedWorkSettled === true &&
            (yield* Ref.get(thread.nested))
          ) {
            yield* Deferred.succeed(thread.nestedWaiting, undefined);
            yield* Deferred.await(thread.nestedSettled);
          }
          const woke =
            Option.isSome(laterDone) &&
            input.untilDelegatedWorkSettled === true &&
            (yield* Ref.get(thread.nestedReply)) !== null;
          const laterStatus = (yield* Ref.get(thread.laterRefused)) ? "failed" : "completed";
          return {
            threadId: input.threadId,
            run: runOf(Option.isSome(laterDone) ? laterStatus : "running", boxLaterRunId),
            timedOut: Option.isNone(laterDone),
            ...(woke
              ? {
                  resultRun: runOf("completed", yield* Ref.get(thread.nestedRunId)),
                }
              : {}),
          };
        }
        const done = yield* Deferred.await(thread.finished).pipe(
          Effect.timeoutOption(input.timeoutMs),
        );
        // Only a waiter that asks waits past the run for the thread's own task.
        if (
          Option.isSome(done) &&
          input.untilDelegatedWorkSettled === true &&
          (yield* Ref.get(thread.nested))
        ) {
          yield* Deferred.succeed(thread.nestedWaiting, undefined);
          const settled = yield* Deferred.await(thread.nestedSettled).pipe(
            Effect.timeoutOption(input.timeoutMs),
          );
          return {
            threadId: input.threadId,
            run: runOf(yield* Ref.get(thread.status), runId),
            timedOut: Option.isNone(settled),
            ...(Option.isSome(settled) ? { resultRun: runOf("completed", boxLaterRunId) } : {}),
          };
        }
        // Unpinned, a wait reports the latest run: a later one once there is one.
        const later = input.runId === undefined && (yield* Ref.get(thread.laterReply)) !== null;
        return {
          threadId: input.threadId,
          run: runOf(
            later ? "completed" : yield* Ref.get(thread.status),
            later ? boxLaterRunId : runId,
          ),
          timedOut: Option.isNone(done),
        };
      }),
    getTimelinePage: (threadId, options) =>
      Effect.gen(function* () {
        const { beforePosition } = options;
        if (beforePosition !== undefined && beforePosition < Number.MAX_SAFE_INTEGER) {
          yield* Ref.getAndSet(thread.beforeNextPage, Effect.void).pipe(Effect.flatten);
        }
        if (options.itemId !== undefined && (yield* Ref.get(thread.holdRefill))) {
          yield* Deferred.succeed(thread.readStarted, undefined);
          yield* Deferred.await(thread.releaseRead);
        }
        const reply = yield* Ref.get(thread.reply);
        const later = yield* Ref.get(thread.laterReply);
        const wakeReply = yield* Ref.get(thread.nestedReply);
        const wakeRunId = yield* Ref.get(thread.nestedRunId);
        const error = yield* Ref.get(thread.error);
        // One item per page, with errors available only in the activity view.
        const replies = (
          (yield* Ref.get(thread.timeline)) ?? [
            ...(reply === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:reply"),
                    runId,
                    text: reply,
                    type: "assistant_message",
                  },
                ]),
            ...(error === null
              ? []
              : [{ id: TurnItemId.make("item:error"), runId, text: error, type: "error" }]),
            ...(later === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:later-reply"),
                    runId: boxLaterRunId,
                    text: later,
                    type: "assistant_message",
                  },
                ]),
            ...(wakeReply === null
              ? []
              : [
                  {
                    id: TurnItemId.make("item:wake-reply"),
                    runId: wakeRunId,
                    text: wakeReply,
                    type: "assistant_message",
                  },
                ]),
          ]
        )
          // Position 0 is the task's prompt, which the follower reads past.
          .map((entry, index) => ({ ...entry, position: index + 1 }));
        const visible =
          options.itemId === undefined
            ? replies.filter(
                (entry) => options.view === "activity" || entry.type === "assistant_message",
              )
            : replies.filter((entry) => entry.id === options.itemId);
        const pageSize = yield* Ref.get(thread.pageSize);
        const matching =
          beforePosition === undefined
            ? visible
                .filter((entry) => entry.position > (options.afterPosition ?? -1))
                .slice(0, pageSize)
            : visible.filter((entry) => entry.position < beforePosition).slice(-pageSize);
        return {
          items: matching.map(({ id, runId: itemRunId, text, position, type }) => {
            const baseItem = {
              id,
              threadId,
              runId: itemRunId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed" as const,
              title: null,
              startedAt: DateTime.makeUnsafe(0),
              completedAt: DateTime.makeUnsafe(0),
              updatedAt: DateTime.makeUnsafe(0),
            };
            const item: OrchestrationV2TurnItem =
              type === "error"
                ? {
                    ...baseItem,
                    type: "error",
                    failure: {
                      class: "provider_error",
                      message: text,
                      code: null,
                      retryable: null,
                    },
                  }
                : {
                    ...baseItem,
                    type: "assistant_message",
                    messageId: MessageId.make(`message:${id}`),
                    text,
                    streaming: false,
                  };
            return {
              position,
              visibility: "local" as const,
              sourceThreadId: threadId,
              sourceItemId: id,
              item,
            };
          }),
          totalItems: replies.length + 1,
          hasMore:
            options.itemId === undefined &&
            matching.length > 0 &&
            visible.some((entry) => entry.position > matching.at(-1)!.position),
          hasEarlier:
            beforePosition !== undefined &&
            matching.length > 0 &&
            visible[0]!.position < matching[0]!.position,
        };
      }),
    interruptThread: (input) =>
      recordStop(input.commandId, "interrupt").pipe(
        Effect.as({
          type: "interrupt_requested" as const,
          run: runOf("running"),
          dispatch: { sequence: 0, storedEvents: [] },
        }),
      ),
    dispatch: (command) =>
      command.type === "thread.stop"
        ? recordStop(command.commandId, "thread.stop").pipe(
            Effect.as({ sequence: 0, storedEvents: [] }),
          )
        : Effect.die(`The box does not expect ${command.type}`),
    stopDelegatedTasks: (input) => recordStop(input.commandId, "delegated-tasks"),
    sendToThread: (input) => {
      const queued = input.mode === "queue" || input.mode === "restart";
      return Ref.update(thread.sent, (seen) => [...seen, input.text]).pipe(
        Effect.andThen(Ref.get(thread.laterTaskId)),
        Effect.map((delegatedTaskId) => ({
          dispatch: { sequence: 0, storedEvents: [] },
          message: {
            id: input.messageId,
            threadId: input.threadId,
            runId: queued ? boxQueuedRunId : boxLaterRunId,
            nodeId: null,
            createdBy: "agent" as const,
            creationSource: "mcp" as const,
            role: "user" as const,
            text: input.text,
            attachments: [],
            turnId: null,
            streaming: false,
            createdAt: DateTime.makeUnsafe(0),
            updatedAt: DateTime.makeUnsafe(0),
          },
          run: queued
            ? runOf(
                input.mode === "queue" ? "queued" : "starting",
                boxQueuedRunId,
                2,
                input.messageId,
              )
            : {
                ...runOf("running", boxLaterRunId, 2, input.messageId),
                ...(delegatedTaskId === undefined ? {} : { delegatedTaskId }),
              },
          turnItem: null,
          // As an agent that cannot restart its turn does: the message runs as the next one, which
          // may have started by the time the send is read back.
          delivery:
            input.mode === "restart" ? "restarted" : queued ? "queued" : ("started" as const),
        })),
      );
    },
  } satisfies Partial<Threads>;
  const layerBoxCore = (() => {
    const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
    const layerStores = Layer.mergeAll(
      layerDatabase,
      EventStore.layer.pipe(Layer.provide(layerDatabase)),
      ProjectionStore.layer.pipe(Layer.provide(layerDatabase), Layer.provide(NodeCrypto.layer)),
    );
    const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
      { name: "remote-delegation-box" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        continuationRequests: Layer.succeed(
          ProviderContinuationRequests.ProviderContinuationRequests,
          { offer: () => Effect.void, take: Effect.never },
        ),
      },
    );
    const layerConfig = ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-remote-delegation-box-",
    }).pipe(Layer.provide(NodeServices.layer));
    const layerBoxSecrets = ServerSecretStore.layer.pipe(
      Layer.provideMerge(layerConfig),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return ThreadManagement.layer.pipe(
      Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
      Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
      Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
      Layer.provideMerge(layerStores),
      Layer.provideMerge(layerBoxSecrets),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
  })();
  const layerBoxThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (base) =>
      ThreadManagement.ThreadManagementService.of({
        ...base,
        getThreadShell: (threadId) =>
          there(mocked.getThreadShell(threadId), (real) => real.getThreadShell(threadId)),
        getProjectThreadRecords: (input, kinds, options) =>
          there(requireProjectThreadRecords(input), (real) =>
            real.getProjectThreadRecords(input, kinds, options),
          ),
        getThreadRecords: (threadId, kinds, options) =>
          there(requireThreadRecords(threadId), (real) =>
            real.getThreadRecords(threadId, kinds, options),
          ),
        getRunCount: (threadId) =>
          there(mocked.getRunCount(threadId), (real) => real.getRunCount(threadId)),
        waitForThread: (input) =>
          there(mocked.waitForThread(input), (real) => real.waitForThread(input)),
        getTimelinePage: (threadId, options) =>
          there(mocked.getTimelinePage(threadId, options), (real) =>
            real.getTimelinePage(threadId, options),
          ),
        getMessagesById: (threadId, ids) =>
          there(Effect.succeed(new Map()), (real) => real.getMessagesById(threadId, ids)),
        interruptThread: (input) =>
          there(mocked.interruptThread(input), (real) => real.interruptThread(input)),
        dispatch: (command) =>
          there(mocked.dispatch(command), (real) =>
            recordStop(command.commandId, "thread.stop").pipe(
              Effect.when(Effect.succeed(command.type === "thread.stop")),
              Effect.andThen(real.dispatch(command)),
            ),
          ),
        stopDelegatedTasks: (input) =>
          there(mocked.stopDelegatedTasks(input), (real) =>
            recordStop(input.commandId, "delegated-tasks").pipe(
              Effect.andThen(real.stopDelegatedTasks(input)),
            ),
          ),
        sendToThread: (input) =>
          there(mocked.sendToThread(input), (real) => real.sendToThread(input)),
      }),
    ),
  );
  const layerBoxLaunches = Layer.effect(
    ThreadLaunch.ThreadLaunchService,
    Effect.map(ThreadLaunch.ThreadLaunchService, (real) =>
      ThreadLaunch.ThreadLaunchService.of({
        ...real,
        launch: (input) =>
          Effect.suspend(() =>
            input.modelSelection !== undefined &&
            input.modelSelection.instanceId === options?.refuses
              ? Effect.fail(
                  new ThreadManagement.ThreadManagementProviderInstanceDisabledError({
                    projectId: input.projectId,
                    instanceId: input.modelSelection.instanceId,
                  }),
                )
              : Ref.get(thread.runless),
          ).pipe(
            Effect.flatMap((runless) =>
              Ref.set(thread.launched, input.threadId!).pipe(
                Effect.andThen(Ref.set(thread.launchedIn, input.projectId)),
                Effect.andThen(Ref.set(thread.linkOrigin, input.linkOrigin ?? null)),
                Effect.andThen(Ref.set(thread.delegatedFrom, input.delegatedFrom ?? null)),
                Effect.andThen(Ref.set(thread.message, input.initialMessage?.text ?? null)),
                Effect.andThen(
                  Ref.set(thread.launchedWith, {
                    modelSelection: input.modelSelection,
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                    workspaceStrategy: input.workspaceStrategy,
                  }),
                ),
                Effect.andThen(Effect.flatten(Ref.get(thread.afterLaunch))),
                Effect.as({
                  threadId: input.threadId!,
                  projection: {
                    ...idleThreadProjection({
                      ...liveThreadShell(input.threadId!, {
                        runtimeMode: input.runtimeMode,
                        interactionMode: input.interactionMode,
                      }),
                      projectId: input.projectId,
                      title: input.title,
                      modelSelection: input.modelSelection ?? modelSelection,
                    }),
                    runs:
                      input.initialMessage?.messageId && !runless
                        ? [runOf("running", runId, 1, input.initialMessage.messageId)]
                        : [],
                  },
                  resumed: false,
                }),
              ),
            ),
          ),
      }),
    ),
  );
  const boxClaudeAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId: boxClaude.instanceId,
    driver: boxClaude.driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("No provider process needed"),
  };
  const layerBoxEnv = Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(box.environmentId),
    getDescriptor: Effect.succeed(box),
  });
  const layerBoxPeerLinks = PeerMcpClient.layer.pipe(
    Layer.provideMerge(PeerLinks.layer),
    Layer.provide(FetchHttpClient.layer),
  );
  const layerBoxSupport = McpToolkitSupport.layerMcpToolkitSupport.pipe(
    Layer.provide(layerBoxPeerLinks),
    Layer.provide(layerBoxEnv),
    Layer.provide(FetchHttpClient.layer),
  );
  const core = options?.core;
  return Layer.mergeAll(
    McpHttpServer.layerOrchestratorToolkit,
    McpHttpServer.layerThreadToolkit,
    McpHttpServer.layerProjectRegistration,
    core === undefined
      ? Layer.empty
      : Layer.effectDiscard(
          Orchestrator.OrchestratorV2.pipe(Effect.flatMap((real) => Ref.set(core, real))),
        ),
  ).pipe(
    Layer.provide(DocumentText.layer),
    Layer.provide(layerBoxThreads),
    Layer.provide(layerBoxLaunches),
    Layer.provide(
      Layer.effect(
        ManagedProjectFolders.ManagedProjectFolders,
        Effect.map(ManagedProjectFolders.ManagedProjectFolders, (real) =>
          ManagedProjectFolders.ManagedProjectFolders.of({ ...real, namedProjectsRoot: "/p" }),
        ),
      ),
    ),
    Layer.provide(ProviderRegistryMock.layer(options?.providers ?? [boxClaude])),
    Layer.provide(
      ProviderAdapterRegistry.layerFromAdapters([
        boxClaudeAdapter,
        { ...boxClaudeAdapter, instanceId: opusHere.instanceId },
        { ...boxClaudeAdapter, instanceId: neonHere.instanceId, driver: neonHere.driver },
        adapter,
      ]),
    ),
    Layer.provide(
      Layer.effect(
        ProjectService.ProjectService,
        Effect.map(ProjectService.ProjectService, (real) =>
          ProjectService.ProjectService.of({
            ...real,
            getById: (id) =>
              Effect.succeed(Option.fromNullishOr(projects.find((project) => project.id === id))),
            // More than a page, so finding the project with this repository pages.
            listPage: ({ cursor, limit }) =>
              Effect.succeed({
                projects: projects.slice(cursor, cursor + limit),
                nextCursor: cursor + limit < projects.length ? cursor + limit : null,
              }),
          }),
        ),
      ),
    ),
    Layer.provide(layerBoxSupport),
    Layer.provide(layerBoxCore),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "remote-delegation", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "remote-delegation", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/** The box's only provider: a Claude instance, under its own id. */
const boxClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claude-box"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-13T00:00:00.000Z",
  models: [
    { slug: "claude-sonnet-4-6", name: "Claude Sonnet", isCustom: false, capabilities: null },
    {
      slug: "claude-medium",
      name: "Claude Medium",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: ["low", "medium", "high"].map((id) => ({
              id,
              label: id,
              isDefault: id === "medium",
            })),
          },
        ],
      },
    },
  ],
  slashCommands: [],
  skills: [],
};

const codex: ServerProvider = {
  ...boxClaude,
  instanceId,
  driver,
  models: [
    {
      slug: modelSelection.model,
      name: "GPT-5.4",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Effort",
            type: "select",
            options: ["low", "high"].map((id) => ({ id, label: id, isDefault: id === "low" })),
          },
        ],
      },
    },
  ],
};

const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed"),
} as ProviderAdapter.ProviderAdapter["Service"];

/**
 * The laptop: a real orchestrator (in-memory SQLite) whose parent thread has
 * a live run, the real orchestrator toolkit, and RemoteDelegation. Built in
 * its own scope so a test can tear it down and build it again on the same
 * database, as a restart does.
 */
const makeLaptop = (
  database: Context.Context<SqlClient.SqlClient>,
  offers: SubscriptionRef.SubscriptionRef<
    ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
  >,
  /** The laptop's links from before a restart, which keep their sessions there. */
  kept?: Context.Context<Layer.Success<ReturnType<typeof layerLinkingEnvironment>>>,
  /** Runs as each follow attempt here starts, on its follower's fiber. */
  beforeFollow: Effect.Effect<void, Orchestrator.OrchestratorV2Error> = Effect.void,
  /** Its folder is a plain one, and its workers may start elsewhere by default. */
  machine: {
    readonly plainFolder?: string;
    readonly workersOn?: EnvironmentId | undefined;
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly wrapProjectionStore?: ProviderReplayHarness.ProviderReplayLayerOptions["wrapProjectionStore"];
  } = {},
) =>
  Effect.gen(function* () {
    const adaptersHere = [
      adapter,
      ...[opusHere, neonHere].map(({ instanceId, driver }) => ({ ...adapter, instanceId, driver })),
    ];
    const settings = ServerSettings.layerTest({ workerEnvironmentId: machine.workersOn ?? null });
    const linking =
      kept ??
      (yield* layerLinkingEnvironment(laptop, undefined, undefined, settings).pipe(Layer.build));
    const layerDatabase = Layer.succeedContext(database);
    const layerOrchestrator = Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "remote-delegation-laptop" },
        ProviderAdapterRegistry.layerFromAdapters(adaptersHere),
        {
          databaseLayer: layerDatabase,
          runEffectWorker: false,
          ...(machine.wrapProjectionStore
            ? { wrapProjectionStore: machine.wrapProjectionStore }
            : {}),
          continuationRequests: Layer.succeed(
            ProviderContinuationRequests.ProviderContinuationRequests,
            {
              offer: (request) => SubscriptionRef.update(offers, (seen) => [...seen, request]),
              take: Effect.never,
            },
          ),
        },
      ),
    );
    const layerThreads = ThreadManagement.layer.pipe(
      Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
      Layer.provideMerge(
        Layer.merge(
          layerOrchestrator,
          // Antigravity is off until someone switches it on.
          ServerSettings.layerTest({
            providerInstances: {
              [neonHere.instanceId]: { driver: neonHere.driver, enabled: true },
            },
          }),
        ),
      ),
    );
    const laptopProject: Project = {
      id: ProjectId.make("project:laptop"),
      title: "app",
      workspaceRoot: machine.plainFolder ?? "/home/me/app",
      ...(machine.plainFolder === undefined
        ? {}
        : { trackedFolders: [{ path: `${machine.plainFolder}/notes`, name: "notes" }] }),
      // A cold enrichment cache: the project itself reports no identity yet.
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      deletedAt: null,
    };
    const laptopRepoIdentity: RepositoryIdentity = {
      canonicalKey: "github.com/acme/app",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "git@github.com:acme/app.git",
      },
    };
    const layerHere = Layer.merge(
      McpHttpServer.layerOrchestratorToolkit,
      McpHttpServer.layerThreadToolkit,
    ).pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(
        RemoteDelegation.layer.pipe(
          Layer.provide(
            Layer.effect(
              ThreadManagement.ThreadManagementService,
              Effect.gen(function* () {
                const threads = yield* ThreadManagement.ThreadManagementService;
                return {
                  ...threads,
                  getThreadEventSequence: (threadId: ThreadId) =>
                    beforeFollow.pipe(Effect.andThen(threads.getThreadEventSequence(threadId))),
                };
              }),
            ),
          ),
          Layer.provideMerge(Layer.merge(PeerForwarding.layer, LinkedFiles.layer)),
          Layer.provide(
            Layer.effect(
              ProjectService.ProjectService,
              Effect.map(ProjectService.ProjectService, (real) =>
                ProjectService.ProjectService.of({
                  ...real,
                  getById: () => Effect.succeedSome(laptopProject),
                }),
              ),
            ),
          ),
          Layer.provide(
            Layer.effect(
              RepositoryIdentityResolver.RepositoryIdentityResolver,
              Effect.map(RepositoryIdentityResolver.RepositoryIdentityResolver, (real) =>
                RepositoryIdentityResolver.RepositoryIdentityResolver.of({
                  ...real,
                  resolve: (cwd) =>
                    Effect.succeed(cwd === "/home/me/app" ? laptopRepoIdentity : null),
                }),
              ),
            ),
          ),
        ),
      ),
      Layer.provide(
        ProviderRegistryMock.layer(
          machine.providers ?? (machine.workersOn === undefined ? [] : [codex]),
        ),
      ),
      Layer.provide(ProviderAdapterRegistry.layerFromAdapters(adaptersHere)),
      Layer.provide(McpToolkitSupport.layerMcpToolkitSupport),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(layerThreads),
      Layer.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-remote-delegation-laptop-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
      Layer.provide(NodeServices.layer),
      Layer.fresh,
    );
    const here = yield* Layer.build(layerHere);
    const server = Context.get(here, McpServer.McpServer);
    return {
      links: Context.get(linking, PeerLinks.PeerLinks),
      settings: Context.get(linking, ServerSettings.ServerSettingsService),
      orchestrator: Context.get(here, Orchestrator.OrchestratorV2),
      remote: Context.get(here, RemoteDelegation.RemoteDelegation),
      threads: Context.get(here, ThreadManagement.ThreadManagementService),
      projections: Context.get(here, ProjectionStore.ProjectionStoreV2),
      sink: Context.get(here, EventSink.EventSinkV2),
      call: (name: string, args: Record<string, unknown>, scope = parentScope) =>
        Effect.gen(function* () {
          const afterSend = yield* Ref.make(Effect.void);
          const result = yield* server.callTool({ name, arguments: args }).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              ...scope,
              afterResponseSent: (work) => Ref.set(afterSend, work),
            }),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          );
          if (!result.isError) yield* Effect.flatten(Ref.get(afterSend));
          return result;
        }),
    };
  });

const parentThreadId = ThreadId.make("thread:laptop-parent");
const parentRunId = RunId.make("run:laptop-parent");
const parentRootNode = NodeId.make("node:laptop-parent:root");
const parentScope: McpInvocationContext.McpInvocationScope = {
  environmentId: laptop.environmentId,
  requestNamespace: "provider-session:laptop-parent",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session:laptop-parent",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

/** The laptop's parent thread, mid-turn when its agent delegates. */
const seedParent = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  parentModelSelection: ModelSelection = modelSelection,
  captain = false,
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const providerThreadId = ProviderThreadId.make("provider-thread:laptop-parent");
    yield* laptopEnv.orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:create:laptop-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:laptop"),
      title: "Laptop parent",
      ...(captain ? { captain, captainForProject: true } : {}),
      modelSelection: parentModelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* laptopEnv.sink.write({
      commandId: CommandId.make("command:seed:laptop-parent"),
      events: [
        {
          id: EventId.make("event:seed-provider-thread:laptop-parent"),
          type: "provider-thread.updated",
          threadId: parentThreadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: parentThreadId,
            ownerNodeId: parentRootNode,
            nativeThreadRef: { driver, nativeId: "native:laptop-parent", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("event:seed-node:laptop-parent"),
          type: "node.updated",
          threadId: parentThreadId,
          runId: parentRunId,
          nodeId: parentRootNode,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: parentRootNode,
            threadId: parentThreadId,
            runId: parentRunId,
            parentNodeId: null,
            rootNodeId: parentRootNode,
            kind: "root_turn",
            status: "running",
            countsForRun: true,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          id: EventId.make("event:seed-run:laptop-parent"),
          type: "run.updated",
          threadId: parentThreadId,
          runId: parentRunId,
          nodeId: parentRootNode,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: parentRunId,
            threadId: parentThreadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection: parentModelSelection,
            providerThreadId,
            userMessageId: MessageId.make("message:seed-user:laptop-parent"),
            rootNodeId: parentRootNode,
            activeAttemptId: null,
            status: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
  });

const delegateToBox = (laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>) =>
  laptopEnv
    .call("delegate_task", {
      task: "Run the full suite on the box.",
      target: {
        environmentId: box.environmentId,
        providerInstanceId: instanceId,
        model: "gpt-5.4",
      },
      mode: "async",
      clientRequestId: "suite-on-box",
    })
    .pipe(
      Effect.map((result) => {
        expect(result.isError, JSON.stringify(result.content)).toBe(false);
        return result.structuredContent as {
          taskId: NodeId;
          status: string;
          childThreadId: null;
          remoteChild: { environmentId: string; threadId: ThreadId; label: string };
          link?: string;
        };
      }),
    );

/** Waits until the task here has the result its thread there ended with. */
const taskResult = (laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>, taskId: NodeId) =>
  laptopEnv.orchestrator
    .streamStoredEventsFrom({
      threadId: parentThreadId,
      afterSequence: 0,
      eventType: "subagent.updated",
    })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "subagent.updated" &&
          stored.event.payload.id === taskId &&
          stored.event.payload.result !== null,
      ),
      Stream.runHead,
      Effect.map((stored) =>
        Option.isSome(stored) && stored.value.event.type === "subagent.updated"
          ? stored.value.event.payload
          : undefined,
      ),
    );

const captureThreadReads = (
  nativeFetch: typeof globalThis.fetch,
  /** True drops the read; a message refuses it as an invalid call. */
  dropRead?: (input: OrchestratorMcpThreadReadInput) => boolean | string | undefined,
) => {
  const reads: Array<OrchestratorMcpThreadReadInput> = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : null;
    if (body?.startsWith("{")) {
      const rpc: {
        id?: number | string;
        method?: string;
        params?: { name?: string; arguments?: OrchestratorMcpThreadReadInput };
      } = JSON.parse(body);
      if (
        rpc.method === "tools/call" &&
        rpc.params?.name === "t3_thread_read" &&
        rpc.params.arguments !== undefined
      ) {
        reads.push(rpc.params.arguments);
        const dropped = dropRead?.(rpc.params.arguments);
        if (typeof dropped === "string") {
          const error = { code: -32602, message: dropped };
          return Promise.resolve(Response.json({ jsonrpc: "2.0", id: rpc.id, error }));
        }
        if (dropped) {
          return Promise.resolve(new Response(null, { status: 503 }));
        }
      }
    }
    return nativeFetch(input, init);
  };
  return { reads, fetch };
};

const setupDelegation = (options?: {
  readonly access?: AuthMcpClientAccess;
  readonly parentModelSelection?: ModelSelection;
  readonly captain?: boolean;
  readonly startRemote?: boolean;
  readonly box?: BoxOptions;
  readonly here?: Parameters<typeof makeLaptop>[4];
}) =>
  Effect.gen(function* () {
    const thread = yield* makeBoxThread;
    const b = yield* serveBox(thread, options?.box);
    const offers = yield* SubscriptionRef.make<
      ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
    >([]);
    const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
    const a = yield* makeLaptop(database, offers, undefined, undefined, options?.here);
    if (options?.startRemote) yield* a.remote.start();
    yield* linkTo(a.links, b, options?.access ?? "full-access");
    yield* seedParent(a, options?.parentModelSelection, options?.captain);
    return { thread, b, offers, database, a };
  });

it.effect("a task delegated to the box wakes the laptop's parent when it ends there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, offers, a } = yield* setupDelegation();

      const delegated = yield* delegateToBox(a);
      expect(delegated).toMatchObject({
        status: "running",
        childThreadId: null,
        remoteChild: { environmentId: box.environmentId, label: "Box" },
      });
      // The box launched it in the project with the same repository.
      expect(yield* Ref.get(thread.launched)).toBe(delegated.remoteChild.threadId);
      // Its link opens the thread there, so the parent can mention it like any other.
      expect(delegated.link).toBe(
        `[Laptop parent](t3-thread://v2/${box.environmentId}/${delegated.remoteChild.threadId})`,
      );
      // ...naming the parent here, so the thread there links back to it.
      expect(yield* Ref.get(thread.delegatedFrom)).toEqual({
        environmentId: laptop.environmentId,
        threadId: parentThreadId,
        title: "Laptop parent",
      });
      // A retry with the same key launches nothing new and records nothing new.
      const retried = yield* delegateToBox(a);
      expect(retried.taskId).toBe(delegated.taskId);
      expect((yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents).toHaveLength(1);

      // Its provider there has not started the turn yet.
      yield* Ref.set(thread.status, "starting");
      const starting = yield* a.call("task_status", { taskId: delegated.taskId });
      expect(starting.structuredContent).toMatchObject({
        status: "starting",
        workState: "working",
      });
      yield* Ref.set(thread.status, "running");

      const historyReads: Array<string> = [];
      const historyTracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (endTime, exit) => {
            end(endTime, exit);
            const query = span.attributes.get("db.query.text");
            if (
              typeof query === "string" &&
              /\bSELECT\s+payload_json\s+FROM orchestration_v2_projection_(?:runs|context_transfers)\b/i.test(
                query,
              )
            ) {
              historyReads.push(query);
            }
          };
          return span;
        },
      });
      const running = yield* a
        .call("task_status", { taskId: delegated.taskId })
        .pipe(Effect.withTracer(historyTracer));
      expect(running.structuredContent).toMatchObject({
        taskId: delegated.taskId,
        childThreadId: null,
        remoteChild: delegated.remoteChild,
        status: "running",
        workState: "working",
        summary: null,
        hasPendingQuestion: false,
        pendingApproval: null,
      });
      // A running task there needs its local row, not the parent's run or transfer history.
      expect(historyReads).toEqual([]);

      // The internal follower stays subscribed past the public tool's wait budget.
      expect(yield* Deferred.await(thread.firstWait)).toBe(600_000);
      yield* TestClock.adjust("50 seconds");
      yield* Ref.set(thread.reply, "All 412 tests pass on the box.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const task = yield* taskResult(a, delegated.taskId);
      expect(task).toMatchObject({ status: "completed", result: "All 412 tests pass on the box." });
      expect(yield* Ref.get(thread.waitedFor)).toEqual([boxRunId]);
      // The parent's live run claims the result, as for a child here.
      const parentRun = (yield* a.orchestrator.getThreadProjection(parentThreadId)).runs.find(
        (run) => run.id === parentRunId,
      );
      expect(parentRun?.delegatedCompletion?.delivery?.taskIds).toEqual([delegated.taskId]);
      // The wake is offered after the result commits, so the result can be seen first.
      const offered = yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
        Stream.runHead,
      );
      expect(Option.isSome(offered)).toBe(true);

      const messageReads: Array<string> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (endTime, exit) => {
            end(endTime, exit);
            const query = span.attributes.get("db.query.text");
            if (
              typeof query === "string" &&
              /SELECT[\s\S]*FROM orchestration_v2_projection_messages/i.test(query)
            ) {
              messageReads.push(query);
            }
          };
          return span;
        },
      });
      const status = yield* a
        .call("task_status", { taskId: delegated.taskId })
        .pipe(Effect.withTracer(tracer));
      expect(status.structuredContent).toMatchObject({
        status: "completed",
        summary: "All 412 tests pass on the box.",
        latestTerminalStatus: "completed",
        latestTerminalSummary: null,
      });
      // Delivery validation still reads messages; choosing the observer does not need another read.
      expect(messageReads).toHaveLength(2);
      expect(messageReads.filter((query) => !/\bmessage_id\s+IN\b/i.test(query))).toHaveLength(1);
      const acknowledged = yield* a.projections.getThreadRecords(parentThreadId, ["subagents"], {
        subagentIds: [delegated.taskId],
      });
      expect(acknowledged.subagents[0]?.completionDelivery).toEqual({
        state: "acknowledged",
        observedByRunId: parentRunId,
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a remote result cannot reopen a parent that finished during delivery planning", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const read = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let delivering = false;
      const { thread, a } = yield* setupDelegation({
        here: {
          wrapProjectionStore: (store) => ({
            ...store,
            getThreadRecords: (id, fields, filter) =>
              store
                .getThreadRecords(id, fields, filter)
                .pipe(
                  Effect.tap(() =>
                    delivering && id === parentThreadId && filter?.runIds?.[0] === parentRunId
                      ? Deferred.succeed(read, undefined).pipe(
                          Effect.andThen(Deferred.await(resume)),
                        )
                      : Effect.void,
                  ),
                ),
          }),
        },
      });
      const delegated = yield* delegateToBox(a);
      const parent = (yield* a.orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
      delivering = true;
      yield* Ref.set(thread.reply, "All green.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      yield* Deferred.await(read);
      const now = yield* DateTime.now;
      yield* a.sink.write({
        events: [
          {
            id: EventId.make("event:parent-finished-during-delivery"),
            type: "run.updated",
            threadId: parentThreadId,
            runId: parentRunId,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: { ...parent, status: "completed", completedAt: now },
          },
        ],
      });
      yield* Deferred.succeed(resume, undefined);
      yield* taskResult(a, delegated.taskId);
      const after = (yield* a.orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
      expect(after.status).toBe("completed");
      expect(after.delegatedCompletion?.delivery?.taskIds).toEqual([delegated.taskId]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("preserves remote observation guards with no active parent run", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, offers, a } = yield* setupDelegation();
      const delegated = yield* delegateToBox(a);

      yield* Ref.set(thread.reply, "Remote result remains available.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      yield* taskResult(a, delegated.taskId);
      yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
        Stream.runHead,
      );

      const parent = yield* a.projections.getThreadRecords(parentThreadId, ["runs", "subagents"], {
        subagentIds: [delegated.taskId],
      });
      expect(parent.subagents[0]?.completionDelivery?.state).not.toBe("acknowledged");
      const parentRun = parent.runs.find((run) => run.id === parentRunId);
      if (parentRun === undefined) return yield* Effect.die("The parent run was not seeded.");
      const now = yield* DateTime.now;
      const completedParentRun: OrchestrationV2Run = {
        ...parentRun,
        status: "completed",
        completedAt: now,
      };
      yield* a.sink.write({
        commandId: CommandId.make("command:change-remote-result-observer"),
        events: [
          {
            id: EventId.make("event:change-remote-result-observer"),
            type: "run.updated",
            threadId: parentThreadId,
            runId: completedParentRun.id,
            providerInstanceId: completedParentRun.providerInstanceId,
            occurredAt: now,
            payload: completedParentRun,
          },
        ],
      });

      const status = yield* a.call("task_status", { taskId: delegated.taskId });
      expect(status.isError).toBe(true);
      expect(status.content).toEqual([
        {
          type: "text",
          text: JSON.stringify({
            _tag: "OrchestratorMcpFailure",
            code: "parent_not_active",
            message: "The calling provider no longer owns an active thread run.",
          }),
        },
      ]);
      const unacknowledged = yield* a.projections.getThreadRecords(parentThreadId, ["subagents"], {
        subagentIds: [delegated.taskId],
      });
      expect(unacknowledged.subagents[0]?.result).toBe("Remote result remains available.");
      expect(unacknowledged.subagents[0]?.completionDelivery?.state).not.toBe("acknowledged");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task named only by environment inherits the parent's model, within the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      // An explicit Standard must survive, or a Daybreak default there would replace it.
      const parentModelSelection = {
        ...modelSelection,
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "cyberAccessProgram", value: "standard" },
        ],
      };
      // The parent runs with full access; the link allows less.
      const { thread, a } = yield* setupDelegation({
        access: "auto-accept-edits",
        parentModelSelection,
      });

      const result = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: { environmentId: box.environmentId },
      });
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      // The parent's model and options, and the link's modes rather than the parent's.
      expect(yield* Ref.get(thread.launchedWith)).toEqual({
        modelSelection: parentModelSelection,
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      });

      // Asking for more than the link allows is still refused there.
      const broader = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: { environmentId: box.environmentId },
        runtimeMode: "full-access",
        clientRequestId: "broader",
      });
      expect(broader.isError).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  { access: "auto-accept-edits", keepsMode: false },
  { access: "full-access", keepsMode: true },
] as const)(
  "a task inheriting over a $access link carries the parent's agent mode: $keepsMode",
  ({ access, keepsMode }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const effort = { id: "reasoningEffort", value: "high" };
        const mode = { id: "_t3/session-mode", value: "yolo" };
        const { thread, a } = yield* setupDelegation({
          access,
          parentModelSelection: { ...modelSelection, options: [effort, mode] },
        });

        const result = yield* a.call("delegate_task", {
          task: "Run the suite on the box.",
          target: { environmentId: box.environmentId },
        });
        expect(result.isError, JSON.stringify(result.content)).toBe(false);
        expect((yield* Ref.get(thread.launchedWith))?.modelSelection.options).toEqual(
          keepsMode ? [effort, mode] : [effort],
        );
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  { name: "an omitted effort", target: {}, gets: "high" },
  { name: "another option named", target: { options: { fast: true } }, gets: "high" },
  { name: "an ordinary thread", target: {}, gets: "low", captain: false },
])("a captain's task over a link, with $name, runs at $gets", ({ target, gets, captain = true }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation({
        parentModelSelection: {
          ...modelSelection,
          options: [{ id: "reasoningEffort", value: "low" }],
        },
        captain,
      });
      const result = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: { environmentId: box.environmentId, ...target },
      });
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      const { options } = (yield* Ref.get(thread.launchedWith))!.modelSelection;
      expect(options?.find(({ id }) => id === "reasoningEffort")?.value).toBe(gets);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  { name: "no options", options: undefined, gets: [{ id: "effort", value: "high" }] },
  { name: "empty options", options: {}, gets: [] },
])("a task naming another model there with $name keeps to the same rule", ({ options, gets }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation();
      const result = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: {
          environmentId: box.environmentId,
          providerInstanceId: boxClaude.instanceId,
          model: "claude-medium",
          ...(options === undefined ? {} : { options }),
        },
      });
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      expect((yield* Ref.get(thread.launchedWith))?.modelSelection.options).toEqual(gets);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task naming another driver there runs on it with the options saved there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, b } = yield* setupDelegation();
      const saved = {
        instanceId: boxClaude.instanceId,
        model: "claude-sonnet-4-6",
        options: [{ id: "effort", value: "high" }],
      };
      yield* b.settings.updateSettings({ defaultModelSelection: saved });

      const result = yield* a.call("delegate_task", {
        task: "Run the suite on the box.",
        target: {
          environmentId: box.environmentId,
          driverKind: "claudeAgent",
          model: "claude-sonnet-4-6",
        },
      });
      expect(result.isError).toBe(false);
      expect((yield* Ref.get(thread.launchedWith))?.modelSelection).toEqual(saved);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("follows an open task again after the laptop restarts", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      // The laptop before the restart delegates, then goes away.
      const delegated = yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* makeLaptop(database, offers);
          yield* linkTo(before.links, b, "full-access");
          yield* seedParent(before);
          return yield* delegateToBox(before);
        }),
      );
      // The task finishes on the box while the laptop is down.
      yield* Ref.set(thread.reply, "Finished while you were away.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);

      const after = yield* makeLaptop(database, offers);
      // The link lives in the laptop's own store, so it needs linking again here.
      yield* linkTo(after.links, b, "full-access");
      yield* after.remote.start();
      const task = yield* taskResult(after, delegated.taskId);
      expect(task).toMatchObject({ status: "completed", result: "Finished while you were away." });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("still gets the report of a task whose chat the user deleted meanwhile", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation();
      const delegated = yield* delegateToBox(a);
      yield* Deferred.await(thread.firstWait);
      yield* a.orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("command:delete:laptop-parent"),
        threadId: parentThreadId,
      });
      yield* Ref.set(thread.reply, "Finished after you deleted the chat.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const task = yield* taskResult(a, delegated.taskId);
      expect(task).toMatchObject({
        status: "completed",
        result: "Finished after you deleted the chat.",
        completionDelivery: { state: "disposed" },
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("fails the task when the box revokes the link, and cancel interrupts it there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, b, a, offers } = yield* setupDelegation();

      const cancelled = yield* delegateToBox(a);
      const cancel = yield* a.call("task_cancel", {
        taskId: cancelled.taskId,
        reason: "Not needed",
      });
      expect(cancel.structuredContent).toEqual({
        taskId: cancelled.taskId,
        status: "cancel_requested",
      });
      // Cancelling stops the thread there as Stop does: its queue and its own tasks too.
      expect(yield* Ref.get(thread.stops)).toEqual(["thread.stop", "delegated-tasks"]);
      expect(yield* taskResult(a, cancelled.taskId)).toMatchObject({
        status: "cancelled",
        completionDelivery: { state: "disposed" },
      });

      // Cancelling again, once the result is in, still stops what came after it there.
      const again = yield* a.call("task_cancel", {
        taskId: cancelled.taskId,
        clientRequestId: "cancel-again",
      });
      expect(again.structuredContent).toEqual({ taskId: cancelled.taskId, status: "cancelled" });
      expect(yield* Ref.get(thread.interrupted)).toBe(2);
      // ...and a retry of that cancel stops nothing new.
      yield* a.call("task_cancel", { taskId: cancelled.taskId, clientRequestId: "cancel-again" });
      expect(yield* Ref.get(thread.interrupted)).toBe(2);
      expect(yield* SubscriptionRef.get(offers)).toHaveLength(0);

      // A second task, then the box revokes the link before it ends.
      const revoked = yield* a
        .call("delegate_task", {
          task: "Another one.",
          target: {
            environmentId: box.environmentId,
            providerInstanceId: instanceId,
            model: "gpt-5.4",
          },
          clientRequestId: "second",
        })
        .pipe(Effect.map((result) => result.structuredContent as { taskId: NodeId }));
      const [session] = yield* b.linkedSessions;
      yield* b.auth.revokeSession(session!.sessionId);
      yield* Deferred.succeed(thread.finished, undefined);
      const failed = yield* taskResult(a, revoked.taskId);
      expect(failed?.status).toBe("failed");
      expect(failed?.result).toBe(
        "The linked environment no longer accepts this link. It may have been revoked there; link it again.",
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task's result is its own run's whole last reply, not a later run's", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation();

      const result = yield* a.call("delegate_task", {
        task: "Review the diff.",
        role: "review",
        target: { environmentId: box.environmentId },
        clientRequestId: "review-on-box",
      });
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      const { taskId } = result.structuredContent as { taskId: NodeId };
      // The role reaches the thread there, as it does a child here.
      expect(yield* Ref.get(thread.message)).toMatch(
        /^Act as the review sub-agent for this task\. .+\n\nReview the diff\.$/u,
      );

      // A reply longer than one read, then a later run's reply on the same thread.
      const long = "x".repeat(45_000);
      yield* Ref.set(thread.reply, long);
      yield* Ref.set(thread.laterReply, "Someone else asked a follow-up.");
      yield* Ref.set(thread.executedModel, "gpt-5.4-mini");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const task = yield* taskResult(a, taskId);
      expect(task?.status).toBe("completed");
      expect(task?.result).toBe(
        `Requested model gpt-5.4; the provider reported running gpt-5.4-mini.\n\n${long}`,
      );
      const status = yield* a.call("task_status", { taskId });
      expect(status.structuredContent).toMatchObject({
        status: "completed",
        executedModel: "gpt-5.4-mini",
      });
      // Every wait was for the run the launch started.
      const waits = yield* Ref.get(thread.waitedFor);
      expect(waits.length).toBeGreaterThan(0);
      expect(waits.every((runId) => runId === boxRunId)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task whose thread there waits on its own task ends with the answer after it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation();
      const delegated = yield* delegateToBox(a);

      // The task's run there ends after delegating a review of its own.
      yield* Ref.set(thread.executedModel, "gpt-5.4-mini");
      yield* Ref.set(thread.nested, true);
      yield* Ref.set(thread.reply, "Started a review; I will answer when it reports.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const first = yield* Effect.raceFirst(
        Deferred.await(thread.nestedWaiting).pipe(Effect.as("waiting there" as const)),
        taskResult(a, delegated.taskId).pipe(Effect.as("completed here" as const)),
      );
      expect(first).toBe("waiting there");

      // The review reports and wakes the thread there, whose next run answers.
      yield* Ref.set(thread.laterReply, "The review found two issues; both are fixed.");
      yield* Deferred.succeed(thread.nestedSettled, undefined);
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
        status: "completed",
        result: "The review found two issues; both are fixed.",
      });
      const status = yield* a.call("task_status", { taskId: delegated.taskId });
      expect(status.structuredContent).toMatchObject({
        status: "completed",
        executedModel: null,
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("the same key from another provider session is another task", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a } = yield* setupDelegation();

      const first = yield* delegateToBox(a);
      const later = yield* a.call(
        "delegate_task",
        {
          task: "Run the full suite on the box.",
          target: { environmentId: box.environmentId },
          clientRequestId: "suite-on-box",
        },
        { ...parentScope, requestNamespace: "provider-session:laptop-parent-2" },
      );
      expect(later.isError, JSON.stringify(later.content)).toBe(false);
      const second = later.structuredContent as {
        taskId: NodeId;
        remoteChild: { threadId: ThreadId };
      };
      expect(second.taskId).not.toBe(first.taskId);
      expect(second.remoteChild.threadId).not.toBe(first.remoteChild.threadId);
      expect((yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents).toHaveLength(2);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("reports the failed remote run's error instead of its earlier reply", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, offers, a } = yield* setupDelegation();
      const delegated = yield* delegateToBox(a);
      yield* Ref.set(thread.reply, "Working before the provider failed.");
      const error = "Provider failed: authentication expired on the destination.";
      yield* Ref.set(thread.error, error);
      yield* Ref.set(thread.status, "failed");
      yield* Deferred.succeed(thread.finished, undefined);
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
        status: "failed",
        result: error,
      });
      const status = yield* a.call("task_status", { taskId: delegated.taskId });
      expect(status.structuredContent).toMatchObject({
        status: "failed",
        summary: error,
        latestTerminalStatus: "failed",
        latestTerminalSummary: null,
      });
      const offered = yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
        Stream.runHead,
      );
      expect(Option.isSome(offered)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each(["tail-error", "middle-error", "reply-fallback", "cancel-refill"] as const)(
  "reads a failed task through full activity pages (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const { reads, fetch } = captureThreadReads(yield* FetchHttpClient.Fetch);
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const { thread, a } = yield* setupDelegation();
          const delegated = yield* delegateToBox(a);
          const result = `Provider details: ${"detail ".repeat(8_000)}end.`;
          const middle = scenario !== "tail-error";
          const ownType = scenario === "reply-fallback" ? "assistant_message" : "error";
          const history = (count: number, runId: RunId, prefix: string): Array<TimelineEntry> =>
            Array.from({ length: count }, (_, index) => ({
              id: TurnItemId.make(`${prefix}:${index}`),
              runId,
              text: "discarded history ".repeat(120),
              type: "assistant_message",
            }));
          const timeline: Array<TimelineEntry> = [
            ...history(middle ? 150 : 300, boxRunId, "before"),
            { id: TurnItemId.make("selected"), runId: boxRunId, text: result, type: ownType },
            ...(middle ? history(200, boxLaterRunId, "later") : []),
            {
              id: TurnItemId.make("other-error"),
              runId: boxLaterRunId,
              text: "Wrong run",
              type: "error",
            },
          ];
          yield* Ref.set(thread.timeline, timeline);
          yield* Ref.set(thread.pageSize, 100);
          yield* Ref.set(thread.status, "failed");
          if (scenario === "cancel-refill") yield* Ref.set(thread.holdRefill, true);
          yield* Deferred.succeed(thread.finished, undefined);
          if (scenario === "cancel-refill") {
            yield* Deferred.await(thread.readStarted);
            yield* a.threads.stopDelegatedTasks({
              threadId: parentThreadId,
              commandId: CommandId.make("command:stop:mid-refill"),
            });
            yield* Deferred.succeed(thread.releaseRead, undefined);
            expect(yield* taskResult(a, delegated.taskId)).toMatchObject({ status: "interrupted" });
            yield* Deferred.await(thread.interruptedOnce);
            expect(yield* Ref.get(thread.stops)).toContain("thread.stop");
          } else {
            expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
              status: "failed",
              result,
            });
          }
          const pages = reads.filter((read) => read.itemId === undefined && read.limit === 100);
          expect(pages[0]).toMatchObject({ view: "activity", maxCharsPerItem: 20_000 });
          // Only the newest page carries whole texts; a result further back is read on its own.
          for (const read of pages.slice(1)) expect(read.maxCharsPerItem).toBe(1);
          const cursors = pages.map((read) => read.beforePosition ?? -1);
          expect(cursors[0]).toBe(Number.MAX_SAFE_INTEGER);
          expect(cursors).toEqual([...new Set(cursors)].sort((left, right) => right - left));
          if (scenario === "tail-error") expect(pages).toHaveLength(1);
          const refills = reads.filter((read) => read.itemId !== undefined);
          expect(refills[0]).toMatchObject({ itemId: "selected", textOffset: middle ? 1 : 20_000 });
          if (scenario !== "cancel-refill") expect(refills).toHaveLength(middle ? 3 : 2);
        }),
      ).pipe(
        Effect.provide(NodeHttpServer.layerTest),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );
    }),
);

const refusals = {
  "older-peer":
    "Invalid parameters for tool 't3_thread_read': Unknown argument \"beforePosition\". Accepted arguments: threadId, afterPosition.",
  "oldest-peer":
    "Invalid parameters for tool 't3_thread_read': Expected no excess property\n  at [\"beforePosition\"]",
};

it.effect.each([
  "terminal",
  "long",
  "later-run",
  "late-item",
  "growing",
  "shrinking",
  "cancel",
  "no-run",
  "interrupted",
  "older-peer",
  "oldest-peer",
] as const)("reads a task's reply from the newest page back (%s)", (scenario) =>
  Effect.gen(function* () {
    const refusal =
      scenario === "older-peer" || scenario === "oldest-peer" ? refusals[scenario] : undefined;
    const { reads, fetch } = captureThreadReads(yield* FetchHttpClient.Fetch, (input) =>
      input.beforePosition === undefined ? undefined : refusal,
    );
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const { thread, a } = yield* setupDelegation();
        const result =
          scenario === "long"
            ? `Complete ${"detail ".repeat(12_000)}end.`
            : "Authoritative result.";
        const history = (count: number, runId: RunId, prefix: string): Array<TimelineEntry> =>
          Array.from({ length: count }, (_, index) => ({
            id: TurnItemId.make(`${prefix}:${index}`),
            runId,
            text: "History",
            type: "assistant_message",
          }));
        const last = ["terminal", "long", "no-run", "interrupted"].includes(scenario);
        const timeline: Array<TimelineEntry> = [
          ...history(150, boxRunId, "before"),
          {
            id: TurnItemId.make("selected"),
            runId: scenario === "no-run" ? boxLaterRunId : boxRunId,
            text: result,
            type: "assistant_message",
          },
          // One full page, so the reply is the first item of the next.
          ...(last ? [] : history(scenario === "late-item" ? 10 : 200, boxLaterRunId, "later")),
        ];
        yield* Ref.set(thread.timeline, timeline);
        yield* Ref.set(thread.pageSize, scenario === "late-item" ? 10 : 100);
        const changed =
          scenario === "growing"
            ? [...timeline, ...history(101, boxLaterRunId, "growth")]
            : scenario === "shrinking"
              ? timeline.slice(0, 151)
              : scenario === "late-item"
                ? [...history(1, boxRunId, "late"), ...timeline]
                : undefined;
        if (changed !== undefined) {
          yield* Ref.set(thread.beforeNextPage, Ref.set(thread.timeline, changed));
        }
        if (scenario === "cancel") {
          yield* Ref.set(
            thread.beforeNextPage,
            Effect.gen(function* () {
              yield* Deferred.succeed(thread.readStarted, undefined);
              yield* Deferred.await(thread.releaseRead);
            }),
          );
        }
        if (scenario === "no-run") yield* Ref.set(thread.runless, true);
        const delegated = yield* delegateToBox(a);
        const status = scenario === "interrupted" ? scenario : "completed";
        const modelNote = scenario === "terminal" || scenario === "long";
        if (modelNote) yield* Ref.set(thread.executedModel, "gpt-5.4-mini");
        yield* Ref.set(thread.status, status);
        yield* Deferred.succeed(thread.finished, undefined);
        if (scenario === "cancel") {
          yield* Deferred.await(thread.readStarted);
          yield* a.threads.stopDelegatedTasks({
            threadId: parentThreadId,
            commandId: CommandId.make("command:stop:next-page"),
          });
          yield* Deferred.succeed(thread.releaseRead, undefined);
          expect(yield* taskResult(a, delegated.taskId)).toMatchObject({ status: "interrupted" });
          yield* Deferred.await(thread.interruptedOnce);
          expect(yield* Ref.get(thread.stops)).toContain("thread.stop");
        } else {
          expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
            status,
            result: modelNote
              ? `Requested model gpt-5.4; the provider reported running gpt-5.4-mini.\n\n${result}`
              : result,
          });
        }
        const pages = reads.filter((read) => read.itemId === undefined && read.limit === 100);
        const cursors = pages.map((read) => read.beforePosition);
        expect(cursors[0]).toBe(Number.MAX_SAFE_INTEGER);
        if (last) expect(pages).toHaveLength(1);
        if (refusal !== undefined) {
          // Asked once, then scanned from the start with the cursor every peer accepts.
          expect(cursors.slice(1).every((cursor) => cursor === undefined)).toBe(true);
          expect(pages.at(1)?.afterPosition).toBe(0);
        }
        // Positions that moved between two pages start the read over.
        const restarts = cursors.filter((cursor) => cursor === Number.MAX_SAFE_INTEGER).length;
        expect(restarts).toBe(scenario === "late-item" || scenario === "shrinking" ? 2 : 1);
        const refills = reads.filter((read) => read.itemId !== undefined);
        if (scenario === "long")
          expect(refills.map((read) => read.textOffset)).toEqual([20_000, 40_000, 60_000, 80_000]);
      }),
    ).pipe(
      Effect.provide(NodeHttpServer.layerTest),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  }),
);

it.effect("fails the task when its thread there is gone, or the link here is", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation();

      yield* Ref.set(thread.gone, true);
      const gone = yield* delegateToBox(a);
      const failed = yield* taskResult(a, gone.taskId);
      expect(failed?.status).toBe("failed");
      expect(failed?.result).toContain("was not found");

      // The link is forgotten here while the task runs there.
      yield* Ref.set(thread.gone, false);
      const forgotten = yield* a
        .call("delegate_task", {
          task: "Another one.",
          target: { environmentId: box.environmentId },
          clientRequestId: "forgotten",
        })
        .pipe(Effect.map((result) => result.structuredContent as { taskId: NodeId }));
      yield* a.links.unlink(box.environmentId);
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const unlinked = yield* taskResult(a, forgotten.taskId);
      expect(unlinked?.status).toBe("failed");
      expect(unlinked?.result).toContain("not linked to");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("cancel ends the task here even when the link is gone", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation();

      const delegated = yield* delegateToBox(a);
      yield* a.links.unlink(box.environmentId);
      const cancel = yield* a.call("task_cancel", { taskId: delegated.taskId });
      expect(cancel.structuredContent).toEqual({
        taskId: delegated.taskId,
        status: "cancel_requested",
      });
      const task = yield* taskResult(a, delegated.taskId);
      expect(task?.status).toBe("cancelled");
      expect(task?.result).toContain("could not be stopped in Box");
      expect(task?.completionDelivery?.state).toBe("claimed");
      expect(yield* Ref.get(thread.interrupted)).toBe(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("stopping the parent stops its task there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation();

      const delegated = yield* delegateToBox(a);
      // What the delegated-tasks.stop effect runs once the parent's Stop commits.
      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent"),
        reason: "User stopped",
      });
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
        status: "interrupted",
        result: "Stopped with its parent: User stopped",
      });
      // The follower sees it ended here and stops it there.
      yield* Deferred.await(thread.interruptedOnce);
      expect(yield* Ref.get(thread.interrupted)).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("the parent's Stop queues stopping a task that runs only there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { database, a } = yield* setupDelegation();

      yield* delegateToBox(a);
      yield* a.orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("command:thread-stop:remote-only"),
        threadId: parentThreadId,
        reason: "User stopped",
      });
      const sql = Context.get(database, SqlClient.SqlClient);
      const outbox = yield* sql<{ readonly effect_type: string }>`
        SELECT effect_type
        FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${parentThreadId}
      `;
      expect(outbox.some((row) => row.effect_type === "delegated-tasks.stop")).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** A follower retry schedule the test steps: each failed attempt is offered, then waits for `retry`. */
const steppedRetries = Effect.gen(function* () {
  const failed = yield* Queue.unbounded<void>();
  const retry = yield* Queue.unbounded<void>();
  const schedule = Schedule.forever.pipe(
    Schedule.tap(() => Queue.offer(failed, undefined).pipe(Effect.andThen(Queue.take(retry)))),
  );
  return { failed, retry, schedule };
});

it.effect("a follower that keeps hitting defects fails the task and wakes the parent", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const retries = yield* steppedRetries;
      const attempts = yield* Ref.make(0);
      // The defect carries internal detail that the task's result must not.
      const beforeFollow = Ref.update(attempts, (count) => count + 1).pipe(
        Effect.andThen(Effect.die(new Error("A follow attempt hit a bug: defect-detail-4f1c9e"))),
      );
      const a = yield* makeLaptop(database, offers, undefined, beforeFollow).pipe(
        Effect.provideService(RemoteDelegation.FollowRetrySchedule, retries.schedule),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      yield* Queue.take(retries.failed).pipe(
        Effect.andThen(Queue.offer(retries.retry, undefined)),
        Effect.forever,
        Effect.forkScoped,
      );

      const delegated = yield* delegateToBox(a);
      const task = yield* taskResult(a, delegated.taskId);
      expect(yield* Ref.get(attempts)).toBe(3);
      expect(task?.status).toBe("failed");
      expect(task?.result).toContain(delegated.remoteChild.threadId);
      expect(task?.result).not.toContain("defect-detail-4f1c9e");
      const offered = yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => seen.some((offer) => offer.threadId === parentThreadId)),
        Stream.runHead,
      );
      expect(Option.isSome(offered)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** Waits until the task here records that the `stopCount`th Stop after its result reached there. */
const stoppedThere = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  taskId: NodeId,
  // `null` for a cancel's stop, which carries no count.
  stopCount: number | null = 1,
) =>
  laptopEnv.orchestrator
    .streamStoredEventsFrom({
      threadId: parentThreadId,
      afterSequence: 0,
      eventType: "subagent.updated",
    })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "subagent.updated" &&
          stored.event.payload.id === taskId &&
          stored.event.payload.remoteChild?.stoppedThere === true &&
          stored.event.payload.remoteChild.stopCount === (stopCount ?? undefined),
      ),
      Stream.runHead,
      Effect.map((stored) =>
        Option.isSome(stored) && stored.value.event.type === "subagent.updated"
          ? stored.value.event.payload
          : undefined,
      ),
    );

it.effect("stopping the parent stops follow-up work on a task there that has its result", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation({ startRemote: true });
      const delegated = yield* delegateToBox(a);
      yield* Ref.set(thread.reply, "All green.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({
        status: "completed",
        result: "All green.",
      });
      // What a client reads here while the box is away.
      const reportOf = (threadId: string) =>
        a.projections.getRemoteDelegatedTaskReport({
          environmentId: box.environmentId,
          threadId: ThreadId.make(threadId),
        });
      expect(yield* reportOf(delegated.remoteChild.threadId)).toBe("All green.");
      expect(yield* reportOf("thread:someone-elses")).toBe(null);

      // The parent sends the thread there a follow-up, which starts a run there as a new task.
      const sent = yield* a.call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: delegated.remoteChild.threadId,
        message: "Now run the slow suite too.",
      });
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
      const followUpId = (sent.structuredContent as { taskId: NodeId }).taskId;
      expect(yield* Ref.get(thread.sent)).toEqual(["Now run the slow suite too."]);
      expect(yield* Ref.get(thread.interrupted)).toBe(0);

      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent-after-result"),
      });
      // The thread there is stopped as Stop does, for each task, and the first keeps its result.
      const task = yield* stoppedThere(a, delegated.taskId);
      expect(yield* stoppedThere(a, followUpId, null)).toMatchObject({ status: "interrupted" });
      expect((yield* Ref.get(thread.stops)).toSorted()).toEqual([
        "delegated-tasks",
        "delegated-tasks",
        "thread.stop",
        "thread.stop",
      ]);
      expect(task).toMatchObject({ status: "completed", result: "All green." });
      expect(yield* a.projections.getOpenRemoteDelegatedTasks).toEqual([]);

      // A second Stop owes a second stop there, not a replay of the first.
      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent-again"),
      });
      expect(yield* stoppedThere(a, delegated.taskId, 2)).toMatchObject({ status: "completed" });
      expect(yield* stoppedThere(a, followUpId, 1)).toMatchObject({ status: "interrupted" });
      expect(yield* Ref.get(thread.interrupted)).toBe(4);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  { first: "finished", status: "running" },
  { first: "still runs", mode: "queue", status: "pending" },
  { first: "is stopped for it", mode: "restart", status: "running" },
] as const)("a parent whose own run ended hears a follow-up to a task that $first", (row) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, offers, a } = yield* setupDelegation({ startRemote: true });
      const delegated = yield* delegateToBox(a);
      const finishFirst = Effect.gen(function* () {
        yield* Ref.set(thread.reply, "All green.");
        yield* Ref.set(thread.status, "completed");
        yield* Deferred.succeed(thread.finished, undefined);
        expect(yield* taskResult(a, delegated.taskId)).toMatchObject({ result: "All green." });
      });
      if (row.first === "finished") yield* finishFirst;

      // The parent's turn ends, while a background agent of its own still holds its credential.
      const now = yield* DateTime.now;
      const projection = yield* a.orchestrator.getThreadProjection(parentThreadId);
      const run = projection.runs.find((candidate) => candidate.id === parentRunId)!;
      yield* a.sink.write({
        commandId: CommandId.make("command:seed:laptop-parent-ended"),
        events: [
          {
            id: EventId.make("event:seed-background-agent:laptop-parent"),
            type: "provider-thread.updated",
            threadId: parentThreadId,
            driver,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              ...projection.providerThreads[0]!,
              pendingBackgroundTasks: [{ taskId: "native-agent", kind: "subagent" }],
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:seed-run-ended:laptop-parent"),
            type: "run.updated",
            threadId: parentThreadId,
            runId: parentRunId,
            nodeId: parentRootNode,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: { ...run, status: "completed", completedAt: now },
          },
        ],
      });

      const send = a.call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: delegated.remoteChild.threadId,
        message: "Now run the slow suite too.",
        ...("mode" in row ? { mode: row.mode } : {}),
      });
      const sent = yield* send;
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
      const followUp = sent.structuredContent as { taskId?: NodeId };
      expect(followUp.taskId, JSON.stringify(followUp)).toBeDefined();
      // A restart that joins a run which already has its task makes no second one.
      if (row.first === "is stopped for it") {
        expect((yield* send).structuredContent).toMatchObject({ taskId: followUp.taskId });
      }
      const tasks = (yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents;
      expect(tasks.find((task) => task.id === followUp.taskId)).toMatchObject({
        runId: parentRunId,
        status: row.status,
      });
      if (row.first !== "finished") {
        yield* finishFirst;
        // The box's fake ends a queued run only as part of a later turn.
        yield* Deferred.succeed(thread.queuedStarted, "promoted");
      }

      // Its run there ends with its own reply, and the parent wakes for it.
      const wakes = (
        seen: ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>,
      ) => seen.filter((offer) => offer.threadId === parentThreadId).length;
      const wokenBefore = wakes(yield* SubscriptionRef.get(offers));
      yield* Ref.set(thread.laterReply, "The slow suite passes too.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      expect(yield* taskResult(a, followUp.taskId!)).toMatchObject({
        status: "completed",
        result: "The slow suite passes too.",
      });
      const offered = yield* SubscriptionRef.changes(offers).pipe(
        Stream.filter((seen) => wakes(seen) > wokenBefore),
        Stream.runHead,
      );
      expect(Option.isSome(offered)).toBe(true);
      const { runs } = yield* a.orchestrator.getThreadProjection(parentThreadId);
      expect(runs.flatMap((run) => run.delegatedCompletion?.delivery?.taskIds ?? [])).toEqual([
        delegated.taskId,
        followUp.taskId,
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  { target: "a thread", taskId: undefined },
  { target: "another parent's child", taskId: NodeId.make("node:box-parent-task") },
])("[#70392] an agent hears that $target there refused its message", ({ taskId }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation({ startRemote: true });
      const unrelated = ThreadId.make("thread:box-unrelated");
      yield* Ref.set(thread.launched, unrelated);
      yield* Ref.set(thread.laterTaskId, taskId);
      const sent = yield* a.call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: unrelated,
        message: "PINEAPPLE-42",
      });
      expect(sent.structuredContent).toMatchObject({
        delivery: "started",
        ...(taskId === undefined ? {} : { taskId }),
      });

      const sequence = yield* a.orchestrator.getThreadEventSequence(parentThreadId);
      yield* Ref.set(thread.laterRefused, true);
      yield* Deferred.succeed(thread.laterFinished, undefined);
      const notice = yield* a.orchestrator
        .streamStoredEventsFrom({ threadId: parentThreadId, afterSequence: sequence })
        .pipe(
          Stream.filter((stored) => stored.event.type === "message.updated"),
          Stream.runHead,
        );
      expect(Option.getOrThrow(notice).event.payload).toMatchObject({
        text: expect.stringMatching(/was not delivered.*PINEAPPLE-42/),
        notification: {
          outcome: "failed",
          threads: [{ threadId: unrelated, environmentId: box.environmentId }],
        },
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up is still a task when an old run of its parent cannot be read", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, database, a } = yield* setupDelegation({ startRemote: true });
      const delegated = yield* delegateToBox(a);
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      yield* taskResult(a, delegated.taskId);

      const now = yield* DateTime.now;
      const { runs } = yield* a.orchestrator.getThreadProjection(parentThreadId);
      const run = runs.find((candidate) => candidate.id === parentRunId)!;
      const oldRunId = RunId.make("run:laptop-parent:old");
      yield* a.sink.write({
        commandId: CommandId.make("command:seed:laptop-parent-old-run"),
        events: [
          {
            id: EventId.make("event:seed-old-run:laptop-parent"),
            type: "run.updated",
            threadId: parentThreadId,
            runId: oldRunId,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              ...run,
              id: oldRunId,
              ordinal: run.ordinal + 1,
              rootNodeId: null,
              status: "completed",
              completedAt: now,
            },
          },
        ],
      });
      const sql = Context.get(database, SqlClient.SqlClient);
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{}'
        WHERE run_id = ${oldRunId}`;

      const sent = yield* a.call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: delegated.remoteChild.threadId,
        message: "Now run the slow suite too.",
      });
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
      expect(sent.structuredContent).toHaveProperty("taskId");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** A finished task there, then one follow-up that starts its run and, unless told not to, one queued behind it. */
const followUpsBehindEachOther = Effect.fnUntraced(function* (
  queueBehind = true,
  realRuns = false,
) {
  const { thread, b, a } = yield* setupDelegation({ startRemote: true });
  const delegated = yield* delegateToBox(a);
  yield* Ref.set(thread.reply, "All green.");
  yield* Ref.set(thread.status, "completed");
  yield* Deferred.succeed(thread.finished, undefined);
  yield* taskResult(a, delegated.taskId);
  const remoteThreadId = delegated.remoteChild.threadId;
  if (realRuns) {
    yield* a.orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("command:create:box-follow-ups"),
      createdBy: "user",
      creationSource: "web",
      threadId: remoteThreadId,
      projectId: boxProject,
      title: "Suite on the box",
      // As the launch there records it: only the agent that delegated a thread may answer in it.
      linkOrigin: { sessionId: "session:laptop", label: "Laptop", access: "full-access" },
      delegatedFrom: {
        environmentId: laptop.environmentId,
        threadId: parentThreadId,
        title: "Laptop parent",
      },
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* Ref.set(thread.real, a.threads);
  }
  const send = (message: string, mode?: "queue") =>
    a
      .call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: remoteThreadId,
        message,
        ...(mode === undefined ? {} : { mode }),
      })
      .pipe(
        Effect.map((sent) => {
          expect(sent.isError, JSON.stringify(sent.structuredContent)).toBe(false);
          return (sent.structuredContent as { taskId: NodeId }).taskId;
        }),
      );
  const started = yield* send("Now run the slow suite too.");
  const queued = queueBehind ? yield* send("Then the e2e suite.", "queue") : undefined;
  return { thread, a, b, started, queued, remoteThreadId, send };
});

type Laptop = Effect.Success<ReturnType<typeof makeLaptop>>;

const endedRun = (run: OrchestrationV2Run, now: DateTime.Utc) =>
  ({
    id: EventId.make(`event:ended:${run.id}`),
    type: "run.updated",
    threadId: run.threadId,
    runId: run.id,
    providerInstanceId: instanceId,
    occurredAt: now,
    payload: { ...run, status: "completed", startedAt: now, completedAt: now },
  }) as const;

/** Opens a question card on the run there: a `live` one holds its turn, a `message` one does not. */
const askThere = Effect.fnUntraced(function* (
  laptopEnv: Laptop,
  threadId: ThreadId,
  type: "live" | "message",
  thenEnds = false,
) {
  const run = (yield* laptopEnv.orchestrator.getThreadProjection(threadId)).runs[0]!;
  const now = yield* DateTime.now;
  const request = {
    id: RuntimeRequestId.make("request:node-version"),
    nodeId: run.rootNodeId!,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "user_input",
    status: "pending",
    responseCapability:
      type === "live"
        ? { type, providerSessionId: ProviderSessionId.make("session:box") }
        : { type },
    createdAt: now,
    resolvedAt: null,
  } as const;
  const event = {
    id: EventId.make("event:question"),
    type: "runtime-request.updated",
    threadId,
    runId: run.id,
    occurredAt: now,
    payload: request,
  } as const;
  yield* laptopEnv.sink.write({
    events: [
      {
        id: EventId.make("event:question-item"),
        type: "turn-item.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("item:node-version"),
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1_000,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId: request.id,
          questions: [
            {
              id: "node",
              header: "Node",
              question: "Which Node version?",
              options: [{ label: "24", description: "LTS" }],
            },
          ],
        },
      },
      event,
      ...(thenEnds ? [endedRun(run, now)] : []),
    ],
  });
  return { request, event, now };
});

/** Waits until the run that carries this question's notice here has `status`. */
const noticeRun = (
  laptopEnv: Laptop,
  requestId: RuntimeRequestId,
  status: OrchestrationV2Run["status"],
) =>
  laptopEnv.orchestrator
    .streamStoredEventsFrom({
      threadId: parentThreadId,
      afterSequence: 0,
    })
    .pipe(
      Stream.filter(
        ({ event }) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.userMessageId?.endsWith(requestId) === true &&
          event.payload.status === status,
      ),
      Stream.runHead,
    );

const answerThere = (laptopEnv: Laptop, threadId: ThreadId, requestId: RuntimeRequestId) =>
  laptopEnv.call("t3_pending_request", {
    action: "respond",
    environmentId: box.environmentId,
    threadId,
    requestId,
    answers: { node: "24" },
  });

it.effect.each(["live", "message"] as const)("a linked %s question wakes its parent once", (type) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, started, remoteThreadId } = yield* followUpsBehindEachOther(false, true);
      const { request, event, now } = yield* askThere(a, remoteThreadId, type);
      const wakes = a.orchestrator.streamStoredEventsFrom({
        threadId: parentThreadId,
        afterSequence: 0,
        eventType: "message.updated",
      });
      const wake = yield* wakes.pipe(
        Stream.filterMap(({ event }) =>
          event.type === "message.updated" && event.payload.text.includes(request.id)
            ? Result.succeed(event.payload)
            : Result.failVoid,
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(wake.text).toContain(box.environmentId);
      expect(wake.text).toContain(remoteThreadId);
      expect(wake.notification?.sourceRunId).toBe(parentRunId);
      expect(wake.notification?.source).toMatchObject({
        kind: "delegated_task",
        taskIds: [started],
      });
      if (type === "live") {
        yield* a.sink.write({
          events: [
            {
              ...event,
              id: EventId.make("event:answered"),
              payload: { ...request, status: "resolved", resolvedAt: now },
            },
          ],
        });
      } else {
        // Its task is still open and waits for the run the answer queues, so no other task does.
        const answered = yield* answerThere(a, remoteThreadId, request.id);
        expect(answered.isError, JSON.stringify(answered.content)).toBe(false);
        expect(answered.structuredContent).not.toHaveProperty("taskId");
      }
      yield* noticeRun(a, request.id, "cancelled");
      const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
      expect(parent.messages.filter((message) => message.text.includes(request.id))).toHaveLength(
        1,
      );
      expect(parent.subagents).toHaveLength(2);
      const task = parent.subagents.find((candidate) => candidate.id === started);
      expect(task).not.toHaveProperty("openQuestionRequestIds");
      expect(task?.result).toBeNull();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each(["busy", "answering just then"] as const)(
  "a card open when its linked task ends goes with the result of a parent that is %s",
  (parentIs) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { a, started, remoteThreadId } = yield* followUpsBehindEachOther(false, true);
        const endRun = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
          const { runs } = yield* a.orchestrator.getThreadProjection(threadId);
          const now = yield* DateTime.now;
          const run = runs.find((candidate) => candidate.id === runId)!;
          yield* a.sink.write({ events: [endedRun(run, now)] });
        });
        const boxRun = (yield* a.orchestrator.getThreadProjection(remoteThreadId)).runs[0]!;
        // The busy parent already has the card's notice queued. The other hears of it only with
        // the result.
        const busy = parentIs === "busy";
        // Answers after the wait there has the result, before that reaches this side.
        const decided = yield* Deferred.make<void>();
        const early = yield* Effect.forkScoped(
          Deferred.await(decided).pipe(
            Effect.andThen(
              answerThere(a, remoteThreadId, RuntimeRequestId.make("request:node-version")),
            ),
          ),
        );
        const { delegatedTaskResultPending } = a.orchestrator;
        if (!busy)
          vi.spyOn(a.orchestrator, "delegatedTaskResultPending").mockImplementationOnce((...args) =>
            delegatedTaskResultPending(...args).pipe(
              Effect.tap(() => Deferred.succeed(decided, undefined)),
              Effect.tap(() => Fiber.await(early)),
            ),
          );
        const { request } = yield* askThere(a, remoteThreadId, "message", !busy);
        if (busy) {
          yield* noticeRun(a, request.id, "queued");
          yield* endRun(remoteThreadId, boxRun.id);
        }
        const asked = yield* taskResult(a, started);
        const notices = (yield* a.orchestrator.getThreadProjection(parentThreadId)).runs.filter(
          (run) => run.userMessageId?.endsWith(request.id),
        );
        expect(notices.map((run) => run.status)).toEqual(busy ? ["cancelled"] : []);
        expect(asked).toMatchObject({
          status: "completed",
          openQuestionRequestIds: [request.id],
        });

        // An answer goes once, so a refused write and then a failed read must not lose its task.
        if (busy) {
          const { dispatch } = a.orchestrator;
          let refused = false;
          vi.spyOn(a.orchestrator, "dispatch").mockImplementation((command) => {
            if (refused || command.type !== "delegated_task.remote.request")
              return dispatch(command);
            refused = true;
            vi.spyOn(a.orchestrator, "getThreadRecords").mockReturnValueOnce(
              Effect.fail(
                new Orchestrator.OrchestratorProjectionError({ threadId: parentThreadId }),
              ),
            );
            return Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
              }),
            );
          });
        }
        // The answer starts more work there, so it is a new task. It can only be sent once.
        const answered = yield* busy
          ? answerThere(a, remoteThreadId, request.id)
          : Fiber.join(early);
        expect(answered.isError, JSON.stringify(answered.content)).toBe(false);
        expect((yield* answerThere(a, remoteThreadId, request.id)).isError).toBe(true);
        const answerRun = (yield* a.orchestrator.getThreadProjection(remoteThreadId)).runs.at(-1)!;
        const { id: taskId } = yield* a.orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: 0,
            eventType: "subagent.updated",
          })
          .pipe(
            Stream.filterMap(({ event }) =>
              event.type === "subagent.updated" && event.payload.remoteChild?.runId === answerRun.id
                ? Result.succeed(event.payload)
                : Result.failVoid,
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
        // Its task was still open here when that answer came back, so the reply could not name it.
        expect(answered.structuredContent).toEqual({
          sequence: expect.any(Number),
          ...(busy ? { taskId } : {}),
        });
        const { subagents } = yield* a.orchestrator.getThreadProjection(parentThreadId);
        expect(subagents).toHaveLength(3);
        expect(subagents.find((task) => task.id === taskId)).toMatchObject({
          remoteChild: { threadId: remoteThreadId },
          prompt: "Which Node version?\n24",
          status: "running",
        });
        yield* endRun(remoteThreadId, answerRun.id);
        const ended = yield* taskResult(a, taskId);
        expect(ended).toMatchObject({ status: "completed" });
        expect(ended).not.toHaveProperty("openQuestionRequestIds");
        const { runs } = yield* a.orchestrator.getThreadProjection(parentThreadId);
        expect(runs.flatMap((run) => run.delegatedCompletion?.delivery?.taskIds ?? [])).toContain(
          taskId,
        );
        // A parent that reads the result itself is told of the card too.
        const [left, none] = yield* Effect.forEach([started, taskId], (id) =>
          a.call("task_status", { taskId: id }),
        );
        expect(left?.structuredContent).toMatchObject({
          next: expect.stringContaining(request.id),
        });
        expect(none?.structuredContent).not.toHaveProperty("next");
      }),
    ).pipe(
      Effect.provideService(RemoteDelegation.FollowRetrySchedule, Schedule.forever),
      Effect.provide(NodeHttpServer.layerTest),
    ),
);

it.effect(
  "cancelling a queued remote task leaves the rest of the queue unheld after a failed read",
  () =>
    Effect.gen(function* () {
      let statusUnavailable = false;
      const { fetch } = captureThreadReads(
        yield* FetchHttpClient.Fetch,
        (input) => statusUnavailable && input.limit === 1 && input.runLimit === 50,
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { a, queued, remoteThreadId } = yield* followUpsBehindEachOther(true, true);
          const localMessageId = MessageId.make("message:box-local");
          yield* a.orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("command:send:box-local"),
            createdBy: "user",
            creationSource: "web",
            threadId: remoteThreadId,
            messageId: localMessageId,
            text: "Summarize the suite results afterward.",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
          const before = yield* a.orchestrator.getThreadProjection(remoteThreadId);
          const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
          const targetRunId = parent.subagents.find((task) => task.id === queued)?.remoteChild
            ?.runId;
          expect(before.runs.find((run) => run.id === targetRunId)?.status).toBe("queued");
          const localRun = before.runs.find((run) => run.userMessageId === localMessageId);
          expect(localRun?.status).toBe("queued");
          expect(localRun?.queueHeld ?? false).toBe(false);
          statusUnavailable = true;
          const cancel = yield* a.call("task_cancel", { taskId: queued });
          expect(cancel.structuredContent).toEqual({ taskId: queued, status: "cancel_requested" });

          const after = yield* a.orchestrator.getThreadProjection(remoteThreadId);
          expect(after.runs.find((run) => run.id === localRun?.id)?.queueHeld ?? false).toBe(false);
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("cancels a queued remote follow-up beyond the recent runs page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, queued, remoteThreadId } = yield* followUpsBehindEachOther(true, true);
      const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
      const targetId = parent.subagents.find((task) => task.id === queued)?.remoteChild?.runId;
      for (let i = 0; i < 50; i++) {
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:newer:${i}`),
          messageId: MessageId.make(`message:newer:${i}`),
          createdBy: "user",
          creationSource: "web",
          threadId: remoteThreadId,
          text: "Newer work",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
        });
      }
      const before = yield* a.orchestrator.getThreadProjection(remoteThreadId);
      const target = before.runs.find((run) => run.id === targetId)!;
      const active = before.runs.find((run) => run.status === "starting")!;
      expect(target.status).toBe("queued");
      expect(before.runs.filter((run) => run.ordinal > target.ordinal)).toHaveLength(50);
      const status = yield* a.call("task_status", { taskId: queued });
      expect(status.structuredContent).toMatchObject({ status: "queued" });

      yield* a.call("task_cancel", { taskId: queued });

      const { runs } = yield* a.orchestrator.getThreadProjection(remoteThreadId);
      expect({
        target: runs.find((run) => run.id === targetId)?.status,
        active: runs.find((run) => run.id === active.id)?.status,
        newerHeld: runs.filter((run) => run.ordinal > target.ordinal && run.queueHeld).length,
      }).toEqual({ target: "cancelled", active: "starting", newerHeld: 0 });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "cancelling an active remote follow-up beyond the recent runs page stops its thread",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { a, started, remoteThreadId } = yield* followUpsBehindEachOther(false, true);
        const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
        const activeId = parent.subagents.find((task) => task.id === started)?.remoteChild?.runId;
        for (let i = 0; i < 50; i++) {
          yield* a.orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`command:newer:${i}`),
            messageId: MessageId.make(`message:newer:${i}`),
            createdBy: "user",
            creationSource: "web",
            threadId: remoteThreadId,
            text: "Newer work",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
        }
        const before = yield* a.orchestrator.getThreadProjection(remoteThreadId);
        const active = before.runs.find((run) => run.id === activeId)!;
        expect(active.status).toBe("starting");
        expect(before.runs.filter((run) => run.ordinal > active.ordinal)).toHaveLength(50);

        yield* a.call("task_cancel", { taskId: started });

        const { runs } = yield* a.orchestrator.getThreadProjection(remoteThreadId);
        expect({
          active: runs.find((run) => run.id === activeId)?.status,
          newerHeld: runs.filter((run) => run.ordinal > active.ordinal && run.queueHeld).length,
        }).toEqual({ active: "interrupted", newerHeld: 50 });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a message queued behind the original remote run keeps its own task", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation({ startRemote: true });
      const delegated = yield* delegateToBox(a);
      const sent = yield* a.call("t3_thread_send", {
        environmentId: box.environmentId,
        threadId: delegated.remoteChild.threadId,
        mode: "queue",
        message: "Run the other suite afterwards.",
      });
      expect(sent.structuredContent).toMatchObject({
        delivery: "queued",
        taskId: expect.any(String),
      });
      const queued = (sent.structuredContent as { taskId: NodeId }).taskId;
      yield* Ref.set(thread.reply, "First suite passed.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      expect((yield* taskResult(a, delegated.taskId))?.result).toBe("First suite passed.");
      const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
      expect(parent.subagents.find((task) => task.id === queued)).toMatchObject({
        status: "pending",
        result: null,
        remoteChild: { runId: boxQueuedRunId },
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up queued there is pending here until its run starts there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, queued } = yield* followUpsBehindEachOther(true, true);
      const tasks = (yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents;
      expect(tasks.find((task) => task.id === queued)?.status).toBe("pending");
      const status = yield* a.call("task_status", { taskId: queued });
      expect(status.structuredContent).toMatchObject({ status: "queued", workState: "working" });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up queued there runs here once its run starts there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, queued } = yield* followUpsBehindEachOther();
      yield* Deferred.succeed(thread.queuedStarted, "started");
      const started = yield* a.orchestrator
        .streamStoredEventsFrom({
          threadId: parentThreadId,
          afterSequence: 0,
          eventType: "subagent.updated",
        })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "subagent.updated" &&
              stored.event.payload.id === queued &&
              stored.event.payload.status === "running",
          ),
          Stream.runHead,
        );
      expect(Option.isSome(started)).toBe(true);
      const projection = yield* a.orchestrator.getThreadProjection(parentThreadId);
      expect(projection.nodes.find((node) => node.id === queued)?.status).toBe("running");
      expect(
        projection.turnItems.find((item) => item.type === "subagent" && item.subagentId === queued)
          ?.status,
      ).toBe("running");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("remote follow-ups promoted into one turn read and deliver its answer once", () =>
  Effect.gen(function* () {
    const { reads, fetch } = captureThreadReads(yield* FetchHttpClient.Fetch);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { thread, a, started, queued } = yield* followUpsBehindEachOther();
        reads.length = 0;
        yield* Ref.set(thread.pageSize, 100);
        // A different turn gave the same answer. It still gets its own delivery.
        yield* Ref.set(thread.laterReply, "All green.");
        yield* Deferred.succeed(thread.queuedStarted, "promoted");
        yield* Deferred.succeed(thread.laterFinished, undefined);
        const tasks = yield* Effect.all([taskResult(a, started), taskResult(a, queued!)]);
        for (const task of tasks) {
          expect(task).toMatchObject({ status: "completed", result: "All green." });
        }
        const parent = yield* a.orchestrator.getThreadProjection(parentThreadId);
        const deliveries = parent.runs.flatMap(
          (run) => run.delegatedCompletion?.delivery?.taskIds ?? [],
        );
        expect(deliveries.filter((id) => id === started || id === queued)).toHaveLength(1);
        expect(reads).toHaveLength(1);
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up ends here when its own run ends there, with another queued behind it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, started } = yield* followUpsBehindEachOther();
      yield* Ref.set(thread.laterReply, "The slow suite passes too.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      expect(yield* taskResult(a, started)).toMatchObject({
        status: "completed",
        result: "The slow suite passes too.",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up whose run there waits on its own task ends with the answer after it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, started, send } = yield* followUpsBehindEachOther(false);
      // The follow-up's run there ends after delegating a review of its own.
      yield* Ref.set(thread.nested, true);
      yield* Ref.set(thread.laterReply, "Started the review.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      const first = yield* Effect.raceFirst(
        Deferred.await(thread.nestedWaiting).pipe(Effect.as("waiting there" as const)),
        taskResult(a, started).pipe(Effect.as("completed here" as const)),
      );
      expect(first).toBe("waiting there");

      // The next send queues while the thread there is answering the review's result.
      yield* send("Then the e2e suite.", "queue");
      yield* Ref.set(thread.nestedReply, "The review found nothing.");
      yield* Deferred.succeed(thread.nestedSettled, undefined);
      expect(yield* taskResult(a, started)).toMatchObject({
        status: "completed",
        result: "The review found nothing.",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a follow-up keeps its own answer when an older box names another's restarted run", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a, b, started, send } = yield* followUpsBehindEachOther(false);
      yield* Ref.set(b.descriptor, olderBox);
      yield* Ref.set(thread.nested, true);
      yield* Ref.set(thread.laterReply, "The slow suite passes too.");
      yield* Deferred.succeed(thread.laterFinished, undefined);
      yield* Deferred.await(thread.nestedWaiting);

      // The send queued behind it runs and restarts there, and the box names that as the answer.
      yield* send("Then the e2e suite.", "queue");
      yield* Ref.set(thread.nestedRunId, continuationOf(boxQueuedRunId));
      yield* Ref.set(thread.nestedReply, "The e2e suite passes.");
      yield* Deferred.succeed(thread.nestedSettled, undefined);
      expect(yield* taskResult(a, started)).toMatchObject({
        status: "completed",
        result: "The slow suite passes too.",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a parent stopped while the box is unreachable still stops its task there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const retries = yield* steppedRetries;
      const a = yield* makeLaptop(database, offers).pipe(
        Effect.provideService(RemoteDelegation.FollowRetrySchedule, retries.schedule),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      // The box sleeps as soon as the task is there, so its follower's first attempt fails.
      yield* Ref.set(
        thread.afterLaunch,
        Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere")),
      );
      const delegated = yield* delegateToBox(a);
      yield* Queue.take(retries.failed);
      // The parent is stopped meanwhile.
      yield* a.threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("command:stop:laptop-parent-offline"),
      });
      expect(yield* taskResult(a, delegated.taskId)).toMatchObject({ status: "interrupted" });

      // Once the box is back, the follower's next attempt stops the task there.
      yield* Ref.set(b.descriptor, box);
      yield* Queue.offer(retries.retry, undefined);
      yield* Deferred.await(thread.interruptedOnce);
      expect(yield* Ref.get(thread.interrupted)).toBe(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task cancelled while the box is unreachable is stopped there after a restart", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      // Its links outlive the restart, so the box knows it as the same link session.
      const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
      // The laptop cancels while the box sleeps, then restarts before it wakes.
      const delegated = yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* makeLaptop(database, offers, linking);
          yield* linkTo(before.links, b, "full-access");
          yield* seedParent(before);
          const task = yield* delegateToBox(before);
          yield* Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere"));
          yield* before.call("task_cancel", { taskId: task.taskId });
          expect(yield* taskResult(before, task.taskId)).toMatchObject({ status: "cancelled" });
          return task;
        }),
      );
      expect(yield* Ref.get(thread.interrupted)).toBe(0);

      yield* Ref.set(b.descriptor, box);
      const after = yield* makeLaptop(database, offers, linking);
      yield* after.remote.start();
      yield* Deferred.await(thread.interruptedOnce);
      // Once the stop is recorded, nothing is owed there any more.
      yield* stoppedThere(after, delegated.taskId, null);
      expect(yield* after.projections.getOpenRemoteDelegatedTasks).toEqual([]);
      expect(yield* Ref.get(thread.stops)).toEqual(["thread.stop", "delegated-tasks"]);
      // The result here is still the cancel's.
      expect(yield* taskResult(after, delegated.taskId)).toMatchObject({ status: "cancelled" });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("delegations stay in the peer project root unless worktree isolation is asked for", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const repo = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-remote-delegation-repo-",
      });
      const runGit = (args: ReadonlyArray<string>) =>
        spawner
          .exitCode(ChildProcess.make("git", [...args], { cwd: repo }))
          .pipe(Effect.tap((code) => Effect.sync(() => expect(code).toBe(0))));
      yield* runGit(["init", "-b", "main"]);
      yield* runGit([
        "-c",
        "user.email=test@example.com",
        "-c",
        "user.name=Test",
        "commit",
        "--allow-empty",
        "-m",
        "init",
      ]);
      // The peer defaults new threads to worktrees, which a task without worktree isolation must not inherit.
      const { thread, a } = yield* setupDelegation({
        box: { defaultThreadEnvMode: "worktree", workspaceRoot: repo },
      });
      const target = {
        environmentId: box.environmentId,
        providerInstanceId: instanceId,
        model: "gpt-5.4",
      };

      const shared = yield* a.call("delegate_task", {
        task: "Inspect the repo in place.",
        target,
        isolation: "shared",
        clientRequestId: "shared",
      });
      expect(shared.isError, JSON.stringify(shared.content)).toBe(false);
      expect((yield* Ref.get(thread.launchedWith))?.workspaceStrategy).toEqual({ type: "root" });

      const omitted = yield* a.call("delegate_task", {
        task: "Inspect the repo with default isolation.",
        target,
        clientRequestId: "omitted",
      });
      expect(omitted.isError, JSON.stringify(omitted.content)).toBe(false);
      expect((yield* Ref.get(thread.launchedWith))?.workspaceStrategy).toEqual({ type: "root" });

      const worktree = yield* a.call("delegate_task", {
        task: "Edit in a separate worktree.",
        target,
        isolation: "worktree",
        clientRequestId: "worktree",
      });
      expect(worktree.isError, JSON.stringify(worktree.content)).toBe(false);
      expect((yield* Ref.get(thread.launchedWith))?.workspaceStrategy).toMatchObject({
        type: "worktree",
        startFromOrigin: true,
      });
    }),
  ).pipe(Effect.provide(Layer.merge(NodeHttpServer.layerTest, NodeServices.layer))),
);

/** A task whose agent names no machine, as most do. */
const delegateUnnamed = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  args: Record<string, unknown> = {},
) => laptopEnv.call("delegate_task", { task: "Run the full suite.", ...args });

it.effect("a task that names no machine starts on the one set for workers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* makePlainFolder;
      const { thread, a } = yield* setupDelegation({
        captain: true,
        parentModelSelection: {
          ...modelSelection,
          options: [{ id: "reasoningEffort", value: "low" }],
        },
        // Neither side's folder is a repository; only the folder is the same.
        here: { plainFolder, workersOn: box.environmentId },
      });
      const capabilities = yield* a.call("orchestrator_capabilities", {});
      expect(capabilities.structuredContent).toMatchObject({
        workersStartOn: { environmentId: box.environmentId, label: "Box" },
      });

      yield* a.settings.updateSettings({
        workerEnvironmentTaskNotes: { [box.environmentId]: "Push a branch and report." },
      });
      const task = "Run the full suite of tool-kit.";
      const result = yield* delegateUnnamed(a, { task });
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      expect(result.structuredContent).toMatchObject({
        childThreadId: null,
        remoteChild: { environmentId: box.environmentId, label: "Box" },
      });
      expect(result.structuredContent).not.toHaveProperty("startedHere");
      // It gets what a task here would: the captain's model, at a worker's effort.
      expect((yield* Ref.get(thread.launchedWith))?.modelSelection).toMatchObject({
        ...modelSelection,
        options: [{ id: "reasoningEffort", value: "high" }],
      });
      expect(yield* Ref.get(thread.launchedIn)).toBe("project:box-other-7");
      expect(yield* Ref.get(thread.message)).toContain("Push a branch and report.");

      // Sent twice at once, with a key as long as one may be, it is still one task.
      const send = delegateUnnamed(a, { task, clientRequestId: "k".repeat(256) });
      const [first, twin] = yield* Effect.all([send, send], { concurrency: 2 });
      expect(first.isError, JSON.stringify(first.content)).toBe(false);
      expect(twin.structuredContent).toMatchObject({
        taskId: (first.structuredContent as { taskId: string }).taskId,
      });

      // One that names no repository of the folder stays, and so does one about a folder without Git.
      for (const [unfit, reason] of [
        ["Run the full suite.", "names no repository that is there"],
        ["Read notes/report.txt.", "notes, which is not there"],
      ] as const) {
        const stayed = yield* delegateUnnamed(a, { task: unfit });
        expect(stayed.isError, JSON.stringify(stayed.content)).toBe(false);
        expect(stayed.structuredContent).toMatchObject({
          childThreadId: expect.any(String),
          startedHere: expect.stringContaining(reason),
        });
      }

      // Naming this machine keeps a task here.
      const kept = yield* delegateUnnamed(a, { target: { environmentId: laptop.environmentId } });
      expect(kept.isError, JSON.stringify(kept.content)).toBe(false);
      expect(kept.structuredContent).toMatchObject({ childThreadId: expect.any(String) });
      expect(kept.structuredContent).not.toHaveProperty("startedHere");

      // A worker here hands its own tasks on the same way.
      const worker = (kept.structuredContent as { childThreadId: ThreadId }).childThreadId;
      const handedOn = yield* a.call(
        "delegate_task",
        { task },
        { ...parentScope, thread: { ...parentScope.thread!, threadId: worker } },
      );
      expect(handedOn.isError, JSON.stringify(handedOn.content)).toBe(false);
      expect(handedOn.structuredContent).toMatchObject({
        remoteChild: { environmentId: box.environmentId, label: "Box" },
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const proxy = "https://proxy.test:8443";
const opus = "claude-opus-5-6";
/** A provider behind a proxy, with what is known here of its plan. */
const behind = (
  provider: ServerProvider,
  endpoint: string | undefined,
  usedPercent?: number,
): ServerProvider => ({
  ...provider,
  auth: { status: "authenticated", ...(endpoint === undefined ? {} : { endpoint }) },
  ...(usedPercent === undefined
    ? {}
    : {
        usageLimits: {
          checkedAt: "1970-01-01T00:00:00.000Z",
          windows: [
            {
              id: "weekly",
              kind: "weekly",
              label: "Week",
              usedPercent,
              resetsAt: "1970-01-03T00:00:00.000Z",
            },
          ],
        },
      }),
});
const offering = (provider: ServerProvider, slug: string): ServerProvider => ({
  ...provider,
  models: [{ slug, name: slug, isCustom: false, capabilities: null }],
});
const opusHere = offering(
  { ...boxClaude, instanceId: ProviderInstanceId.make("claudeAgent") },
  opus,
);
const neonHere = offering(
  {
    ...boxClaude,
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
  },
  "gemini-4-neon",
);
const opusThere = offering(boxClaude, opus);
const effort = (id: string, isDefault: string): ProviderOptionDescriptor => ({
  id,
  label: "Effort",
  type: "select",
  options: ["low", "high"].map((level) => ({
    id: level,
    label: level,
    isDefault: level === isDefault,
  })),
});
const withOptions = (
  provider: ServerProvider,
  ...optionDescriptors: ReadonlyArray<ProviderOptionDescriptor>
): ServerProvider => ({
  ...provider,
  models: provider.models.map((model) => ({ ...model, capabilities: { optionDescriptors } })),
});
const thinkingOpus = withOptions(opusThere, effort("effort", "low"));
const switched = { instanceId: opusThere.instanceId, model: opus };
const usedUpNoteFor = (model: string, wanted: string = modelSelection.model) =>
  `${wanted} is used up until its limit resets, so you, ${model}, do this instead.`;

interface RelayCase {
  /** What the relay says is used up. */
  readonly relay?: ReadonlyArray<string>;
  /** The proxy behind it, as set here. */
  readonly relayProxy?: string | null;
  /** How full the plan is by the numbers known here alone. */
  readonly used?: number;
  /** Instead of Codex, Claude and Gemini. */
  readonly here?: ReadonlyArray<ServerProvider>;
  readonly there?: ReadonlyArray<ServerProvider>;
  /** The box never says what it has. */
  readonly silent?: boolean;
}

/** Sends a task to a box whose providers the relay may speak for, and counts how often the box is asked. */
const sendPastRelay = Effect.fn(function* ({
  relay = ["codex"],
  relayProxy = proxy,
  used,
  here = [behind(codex, proxy, used), behind(opusHere, proxy), neonHere],
  there = [behind(codex, proxy), behind(opusThere, proxy)],
  silent = false,
  refuses,
  workersOn,
  target,
}: RelayCase & {
  readonly refuses?: ProviderInstanceId | undefined;
  readonly workersOn?: EnvironmentId;
  readonly target?: Record<string, unknown>;
}) {
  const native = yield* FetchHttpClient.Fetch;
  const asked = Promise.withResolvers<void>();
  let questions = 0;
  const answers: Array<string> = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    if (!body.includes('"orchestrator_capabilities"')) return native(input, init);
    questions += 1;
    if (!silent) {
      return native(input, init).then(async (response) => {
        answers.push(await response.clone().text());
        return response;
      });
    }
    asked.resolve();
    return new Promise(() => {});
  };
  return yield* Effect.gen(function* () {
    const { thread, a } = yield* setupDelegation({
      here: { workersOn, providers: here },
      box: { providers: there, refuses },
    });
    const sending = yield* delegateUnnamed(a, target === undefined ? {} : { target }).pipe(
      Effect.forkScoped,
    );
    if (silent) {
      yield* Effect.promise(() => asked.promise);
      yield* TestClock.adjust("6 seconds");
    }
    const result = yield* Fiber.join(sending);
    expect(result.isError, JSON.stringify(result.content)).toBe(false);
    expect(answers.join()).not.toContain("secret");
    const { subagents } = yield* a.orchestrator.getThreadProjection(parentThreadId);
    expect(subagents).toHaveLength(1);
    return {
      result: result.structuredContent,
      task: subagents[0]!,
      launched: (yield* Ref.get(thread.launchedWith))?.modelSelection,
      message: yield* Ref.get(thread.message),
      questions,
    };
  }).pipe(
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.provideService(PlanRoom, Effect.succeed(new Set(relay))),
    Effect.provideService(PlanRoomProxy, Effect.succeed(relayProxy ?? undefined)),
  );
});

it.effect.each<
  RelayCase & {
    readonly name: string;
    readonly refuses?: ProviderInstanceId;
    /** What the caller names beside the machine. */
    readonly target?: Record<string, unknown>;
    /** What it runs on there instead of what was asked for. */
    readonly gets?: Partial<ModelSelection>;
    /** Whether the box is asked what it has. */
    readonly asks?: false;
  }
>([
  {
    name: "is of a used-up provider",
    // Only the proxy's origin counts, and nothing else of its address may leave.
    there: [
      behind(codex, "https://name:secret@proxy.test:8443/v1?key=secret"),
      behind(opusThere, proxy),
    ],
    gets: switched,
  },
  { name: "is used up on its own", relay: [modelSelection.model], gets: switched },
  {
    name: "is used up, with options cleared",
    there: [behind(codex, proxy), behind(thinkingOpus, proxy)],
    target: { options: {} },
    gets: { ...switched, options: [] },
  },
  {
    name: "is used up, with an effort named",
    there: [behind(codex, proxy), behind(thinkingOpus, proxy)],
    target: { options: { reasoningEffort: "low" } },
    gets: { ...switched, options: [{ id: "effort", value: "low" }] },
  },
  {
    name: "is used up, with only a speed named, which the stand-in lacks",
    there: [behind(codex, proxy), behind(thinkingOpus, proxy)],
    target: { options: { serviceTier: "priority" } },
    gets: { ...switched, options: [{ id: "effort", value: "high" }] },
  },
  {
    name: "is used up, with an option named that the stand-in lacks",
    there: [
      behind(withOptions(codex, { id: "fast", label: "Fast", type: "boolean" }), proxy),
      behind(thinkingOpus, proxy),
    ],
    target: { options: { fast: true } },
  },
  {
    name: "is used up, but its name is an alias of another one there",
    there: [
      behind(
        {
          ...codex,
          models: codex.models.map((model) => ({
            ...model,
            slug: "gpt-5.5",
            aliases: [modelSelection.model],
          })),
        },
        proxy,
      ),
      behind(opusThere, proxy),
    ],
  },
  {
    name: "is used up, and offered only there",
    relay: ["claude"],
    here: [behind(codex, proxy)],
    there: [behind(opusThere, proxy), behind(offering(codex, "gpt-6.3-astra"), proxy)],
    target: { providerInstanceId: opusThere.instanceId, model: opus },
    gets: { instanceId: codex.instanceId, model: "gpt-6.3-astra" },
  },
  {
    name: "is offered only there, while nothing is used up",
    relay: [],
    here: [behind(codex, proxy)],
    target: { providerInstanceId: opusThere.instanceId, model: opus },
    asks: false,
  },
  { name: "has room", relay: [], asks: false },
  { name: "has room by the relay, but not by the numbers here", relay: [], used: 100, asks: false },
  { name: "has room, while the stand-in is used up", relay: ["claude"] },
  {
    name: "is used up, on an instance only there, while another provider here offers it too",
    relay: ["claude"],
    here: [behind(offering(codex, opus), proxy)],
    there: [behind(opusThere, proxy), behind(offering(codex, "gpt-6.3-astra"), proxy)],
    target: { providerInstanceId: opusThere.instanceId, model: opus },
    gets: { instanceId: codex.instanceId, model: "gpt-6.3-astra" },
  },
  {
    name: "is used up there, where its provider does not list its models yet",
    there: [behind({ ...codex, models: [] }, proxy), behind(opusThere, proxy)],
    gets: switched,
  },
  {
    name: "is used up there, where the stand-in does not list its models yet",
    there: [behind(codex, proxy), behind({ ...opusThere, models: [] }, proxy)],
    gets: switched,
  },
  { name: "is used up, but no proxy is set", relayProxy: null, asks: false },
  {
    name: "is used up here, but has a plan of its own there",
    there: [behind(codex, "https://other.test:8443"), behind(opusThere, proxy)],
  },
  {
    name: "is used up here, but the box has a proxy of its own at the same local address",
    relayProxy: "http://127.0.0.1:8443",
    there: [behind(codex, "http://127.0.0.1:8443"), behind(opusThere, "http://127.0.0.1:8443")],
  },
  {
    name: "is used up here, but the box names no proxy, as an older server does",
    there: [behind(codex, undefined), behind(opusThere, undefined)],
  },
  { name: "is used up, but the stand-in is missing there", there: [behind(codex, proxy)] },
  {
    name: "is used up, but the stand-in there has a plan of its own",
    there: [behind(codex, proxy), behind(opusThere, "https://other.test:8443")],
  },
  { name: "is used up, and so is the stand-in", relay: ["codex", "claude"] },
  {
    name: "is used up, but the stand-in is switched off there",
    there: [behind(codex, proxy), { ...behind(opusThere, proxy), enabled: false }],
  },
  {
    name: "is used up, but the project there refuses the stand-in",
    refuses: opusThere.instanceId,
  },
  { name: "is used up, but the box does not say what it has in time", silent: true },
])(
  "a task never leaves the machine it names, whose model $name",
  ({ target, gets, asks = true, ...given }) =>
    Effect.gen(function* () {
      const { result, task, launched, message, questions } = yield* sendPastRelay({
        ...given,
        // Workers start here by default, where Gemini has room, and still it stays there.
        target: { environmentId: box.environmentId, ...target },
      });
      expect(result).toMatchObject({
        childThreadId: null,
        remoteChild: { environmentId: box.environmentId },
      });
      const wanted = {
        instanceId: target?.providerInstanceId ?? modelSelection.instanceId,
        model: String(target?.model ?? modelSelection.model),
      };
      expect(launched).toMatchObject(gets ?? wanted);
      expect(task).toMatchObject({ modelSelection: launched });
      expect(message?.includes(usedUpNoteFor(gets?.model ?? opus, wanted.model))).toBe(
        gets !== undefined,
      );
      expect(questions).toBe(asks ? 1 : 0);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each<
  RelayCase & {
    readonly name: string;
    /** What it runs on there, or here once nothing there has room. */
    readonly there: ReadonlyArray<ServerProvider>;
    readonly gets: Partial<ModelSelection>;
    readonly target?: Record<string, unknown>;
    /** Why it starts here instead. */
    readonly startsHere?: string;
    readonly asks?: false;
  }
>([
  {
    name: "is used up there",
    there: [behind(codex, proxy), behind(opusThere, proxy)],
    gets: switched,
  },
  {
    name: "and its stand-in are used up there",
    relay: ["codex", "claude"],
    there: [behind(codex, proxy), behind(opusThere, proxy)],
    gets: { instanceId: neonHere.instanceId, model: "gemini-4-neon" },
    startsHere: "is used up on Box, and nothing there can stand in for it",
  },
  {
    name: "has room there, whatever the numbers here say",
    relay: [],
    used: 100,
    there: [behind(codex, proxy), behind(opusThere, proxy)],
    gets: modelSelection,
    asks: false,
  },
  {
    name: "is used up here, but has a plan of its own there",
    there: [behind(codex, "https://other.test:8443"), behind(opusHere, proxy)],
    gets: modelSelection,
  },
  {
    name: "is used up, and no proxy is set",
    relayProxy: null,
    there: [behind(codex, proxy), behind(opusHere, proxy)],
    gets: { instanceId: opusHere.instanceId, model: opus },
    asks: false,
  },
  {
    name: "is used up, and the box does not say what it has in time",
    silent: true,
    there: [behind(codex, "https://other.test:8443"), behind(opusHere, proxy)],
    gets: { instanceId: opusHere.instanceId, model: opus },
    startsHere: "is used up, and Box did not say in time what else it has",
  },
  {
    name: "is used up by the numbers here, on a provider that the relay does not know",
    here: [behind(codex, proxy), behind(opusHere, proxy), behind(neonHere, undefined, 100)],
    there: [behind(neonHere, undefined), behind(opusHere, proxy)],
    target: { providerInstanceId: neonHere.instanceId, model: "gemini-4-neon" },
    gets: { instanceId: neonHere.instanceId, model: "gemini-4-neon" },
    asks: false,
  },
])(
  "a task sent to the machine set for workers, whose model $name",
  ({ name: _, gets, startsHere, asks = true, ...given }) =>
    Effect.gen(function* () {
      const { result, task, launched, message, questions } = yield* sendPastRelay({
        ...given,
        workersOn: box.environmentId,
      });
      expect(task).toMatchObject({ modelSelection: gets });
      if (startsHere !== undefined) {
        expect(launched).toBeUndefined();
        expect(result).toMatchObject({
          childThreadId: expect.any(String),
          startedHere: `Started on this machine, because ${modelSelection.model} ${startsHere}.`,
        });
      } else {
        expect(launched).toMatchObject(gets);
        expect(result).toMatchObject({ remoteChild: { environmentId: box.environmentId } });
        expect(message?.includes("do this instead.")).toBe(
          gets.model !== (given.target?.model ?? modelSelection.model),
        );
      }
      expect(questions).toBe(asks ? 1 : 0);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a retried review finds the one that runs, whatever has room by now", () =>
  Effect.gen(function* () {
    const relay = yield* Ref.make<ReadonlySet<string>>(new Set());
    const noGemini = behind(neonHere, undefined, 100);
    yield* Effect.gen(function* () {
      const { a } = yield* setupDelegation({
        here: {
          workersOn: box.environmentId,
          providers: [behind(codex, proxy), behind(opusHere, proxy), noGemini],
        },
        box: { providers: [behind(codex, proxy), behind(opusThere, proxy)] },
      });
      for (const target of [{}, { target: { environmentId: box.environmentId } }]) {
        yield* Ref.set(relay, new Set());
        const review = (clientRequestId: string) =>
          a.call("delegate_task", {
            task: "Review the change.",
            role: "review",
            clientRequestId,
            ...target,
          });
        const key = `review-${Object.keys(target).length}`;
        const first = yield* review(key);
        expect(first.isError, JSON.stringify(first.content)).toBe(false);
        yield* Ref.set(relay, new Set(["codex"]));
        const again = yield* review(key);
        expect(again.structuredContent).toMatchObject({
          taskId: (first.structuredContent as { taskId: string }).taskId,
        });
        const another = yield* review(`${key}-new`);
        expect(JSON.stringify(another.content)).toContain("Nothing was started");
      }
    }).pipe(
      Effect.provideService(PlanRoom, Ref.get(relay)),
      Effect.provideService(PlanRoomProxy, Effect.succeed(proxy)),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "a review fails on the machine it names, once the project there refuses its stand-in",
  () =>
    Effect.gen(function* () {
      const { a, thread } = yield* setupDelegation({
        parentModelSelection: { instanceId: neonHere.instanceId, model: "gemini-4-neon" },
        here: { providers: [behind(codex, proxy), behind(opusHere, proxy), neonHere] },
        box: {
          providers: [behind(codex, proxy), behind(opusThere, proxy)],
          refuses: opusThere.instanceId,
        },
      });
      const review = yield* a.call("delegate_task", {
        task: "Review the change.",
        role: "review",
        target: { environmentId: box.environmentId, providerInstanceId: codex.instanceId },
      });
      expect(review.isError).toBe(true);
      expect(yield* Ref.get(thread.launchedWith)).toBeNull();
    }).pipe(
      Effect.provideService(PlanRoom, Effect.succeed(new Set(["codex"]))),
      Effect.provideService(PlanRoomProxy, Effect.succeed(proxy)),
      Effect.scoped,
      Effect.provide(NodeHttpServer.layerTest),
    ),
);

it.effect("a review goes to no machine where only the author's family has room", () =>
  Effect.gen(function* () {
    // With Codex used up, either family may have written the change, and Box has only those two.
    const { a, thread } = yield* setupDelegation({
      here: {
        workersOn: box.environmentId,
        providers: [behind(codex, proxy), behind(opusHere, proxy), neonHere],
      },
      box: { providers: [behind(codex, proxy), behind(opusThere, proxy)] },
    });
    const review = { task: "Review the change.", role: "review" };
    const named = yield* a.call("delegate_task", {
      ...review,
      target: { environmentId: box.environmentId },
    });
    expect(named.isError).toBe(true);
    expect(JSON.stringify(named.content)).toContain("on that machine");
    const unnamed = yield* a.call("delegate_task", review);
    expect(unnamed.isError, JSON.stringify(unnamed.content)).toBe(false);
    expect(yield* Ref.get(thread.launchedWith)).toBeNull();
    const { subagents } = yield* a.orchestrator.getThreadProjection(parentThreadId);
    expect(subagents.map((task) => task.model)).toEqual(["gemini-4-neon"]);
  }).pipe(
    Effect.provideService(PlanRoom, Effect.succeed(new Set(["codex"]))),
    Effect.provideService(PlanRoomProxy, Effect.succeed(proxy)),
    Effect.scoped,
    Effect.provide(NodeHttpServer.layerTest),
  ),
);

it.effect(
  "an agent does not learn where the providers of a linked machine send their requests",
  () =>
    Effect.gen(function* () {
      const { a } = yield* setupDelegation({ box: { providers: [behind(codex, proxy)] } });
      const listed = yield* a.call("orchestrator_capabilities", {
        environmentId: box.environmentId,
      });
      expect(listed.structuredContent).toMatchObject({
        providers: [{ providerInstanceId: codex.instanceId }],
      });
      expect(JSON.stringify(listed)).not.toContain("proxy.test");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

const ownPlan = "https://other.test:8443";
const named = { target: { environmentId: box.environmentId } };
const noReply = () => new Response(null, { status: 502 });
/** An answer to the launch that says nothing of the thread it started. */
const emptyReply = () =>
  Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } });

it.effect.each<{
  readonly name: string;
  readonly send: Record<string, unknown>;
  readonly reply: () => Response;
  /** Where Codex' requests go there. */
  readonly codexAt?: string;
  /** The launch itself was lost, not only its reply. */
  readonly neverRan?: true;
  readonly gets: string;
}>([
  { name: "a lost reply of a named machine", send: named, reply: noReply, gets: opus },
  { name: "an unusable reply of a named machine", send: named, reply: emptyReply, gets: opus },
  { name: "a lost reply of the machine set for workers", send: {}, reply: noReply, gets: opus },
  {
    name: "a launch that never reached the machine set for workers, with a plan of its own",
    send: {},
    reply: noReply,
    codexAt: ownPlan,
    neverRan: true,
    gets: modelSelection.model,
  },
])(
  "the key in the error after $name finds the task or starts it once",
  ({ send, reply, codexAt = proxy, neverRan = false, gets }) =>
    Effect.gen(function* () {
      const native = yield* FetchHttpClient.Fetch;
      const relay = yield* Ref.make<ReadonlySet<string>>(new Set(["codex"]));
      let lost = true;
      let launches = 0;
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
        if (!body.includes('"t3_thread_launch"')) return native(input, init);
        launches += 1;
        if (lost && neverRan) return reply();
        const response = await native(input, init);
        return lost ? reply() : response;
      };
      yield* Effect.gen(function* () {
        const { thread, a } = yield* setupDelegation({
          here: {
            workersOn: "target" in send ? undefined : box.environmentId,
            providers: [codex, opusHere, neonHere],
          },
          box: { providers: [behind(codex, codexAt), behind(opusThere, proxy)] },
        });
        const failed = yield* delegateUnnamed(a, send);
        expect(failed.isError).toBe(true);
        // It may run there, so nothing else is started as well.
        expect(launches).toBe(1);
        const running = yield* Ref.get(thread.launched);
        expect(running === null).toBe(neverRan);
        const model = Ref.get(thread.launchedWith).pipe(
          Effect.map((launch) => launch?.modelSelection?.model),
        );
        if (!neverRan) expect(yield* model).toBe(gets);
        const key = /clientRequestId \\*"([^"\\]+)/.exec(JSON.stringify(failed.content))?.[1];
        expect(key).toBeDefined();
        lost = false;
        // Meanwhile nothing there has room any more, and still that is where it runs.
        if (!neverRan) yield* Ref.set(relay, new Set(["codex", "claude"]));
        const found = yield* delegateUnnamed(a, { ...send, clientRequestId: key });
        const started = yield* Ref.get(thread.launched);
        // The machine there answers a key it knows with the thread it has, whatever model comes along.
        if (neverRan) expect(yield* model).toBe(gets);
        else expect(started).toBe(running);
        expect(found.structuredContent).toMatchObject({ remoteChild: { threadId: started } });
      }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
        Effect.provideService(PlanRoom, Ref.get(relay)),
        Effect.provideService(PlanRoomProxy, Effect.succeed(proxy)),
        Effect.provideService(RemoteDelegation.FollowRetrySchedule, Schedule.recurs(0)),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task starts here when the machine for workers surely did not take it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, b, a } = yield* setupDelegation({ here: { workersOn: box.environmentId } });
      yield* Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere"));
      const key = { clientRequestId: "once" };
      const result = yield* delegateUnnamed(a, key);
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      const started = result.structuredContent as { childThreadId: string; startedHere: string };
      expect(started.startedHere).toContain("because Box could not take it");

      // The same call again, now that the box answers, is still the task here.
      yield* Ref.set(b.descriptor, box);
      const again = yield* delegateUnnamed(a, key);
      expect(again.structuredContent).toMatchObject({ childThreadId: started.childThreadId });
      expect(yield* Ref.get(thread.launched)).toBeNull();

      // With a description of the box, a check that gets no answer keeps a task here.
      yield* a.settings.updateSettings({
        workerEnvironmentNotes: { [box.environmentId]: "It has: app." },
      });
      const unsure = yield* delegateUnnamed(a);
      expect(unsure.structuredContent).toMatchObject({
        startedHere: expect.stringContaining("got no answer"),
      });
      expect(yield* Ref.get(thread.launched)).toBeNull();

      // A named machine is never replaced by this one.
      yield* Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere"));
      const named = yield* delegateUnnamed(a, { target: { environmentId: box.environmentId } });
      expect(named.isError).toBe(true);
      expect((yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents).toHaveLength(2);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a lost launch reply is recovered with the same key and one result", () =>
  Effect.gen(function* () {
    const native = yield* FetchHttpClient.Fetch;
    const launches: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
      const response = await native(input, init);
      if (!body.includes('"t3_thread_launch"')) return response;
      const rpc: { params: { arguments: { clientRequestId: string } } } = JSON.parse(body);
      launches.push(rpc.params.arguments.clientRequestId);
      return launches.length === 1 ? new Response(null, { status: 502 }) : response;
    };
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const { thread, a } = yield* setupDelegation({ startRemote: true });
        const delegated = yield* delegateToBox(a);
        expect(launches).toEqual([expect.any(String), launches[0]]);
        yield* Ref.set(thread.reply, "Recovered.");
        yield* Ref.set(thread.status, "completed");
        yield* Deferred.succeed(thread.finished, undefined);
        expect((yield* taskResult(a, delegated.taskId))?.result).toBe("Recovered.");
        expect((yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents).toHaveLength(
          1,
        );
      }),
    ).pipe(
      Effect.provide(NodeHttpServer.layerTest),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
      Effect.provideService(RemoteDelegation.FollowRetrySchedule, Schedule.recurs(1)),
    );
  }),
);

it.effect("a paused machine takes no new task, not even one that names it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { thread, a } = yield* setupDelegation({ here: { workersOn: box.environmentId } });
      const pause = (paused: Record<string, string>) =>
        a.settings.updateSettings({ workerEnvironmentPaused: paused });
      const named = { target: { environmentId: box.environmentId } };
      const before = yield* delegateUnnamed(a, { ...named, clientRequestId: "before" });
      expect(before.structuredContent).toMatchObject({ remoteChild: expect.anything() });
      const launched = yield* Ref.get(thread.launched);

      yield* pause({ [box.environmentId]: "Box is full." });
      const here = {
        childThreadId: expect.any(String),
        startedHere: expect.stringContaining("Box takes no new tasks for now: Box is full."),
      };
      const during = yield* delegateUnnamed(a, { ...named, clientRequestId: "during" });
      expect(during.isError, JSON.stringify(during.content)).toBe(false);
      expect(during.structuredContent).toMatchObject(here);
      expect((yield* delegateUnnamed(a)).structuredContent).toMatchObject(here);
      expect(yield* Ref.get(thread.launched)).toBe(launched);
      // What went there before is still found there.
      const again = yield* delegateUnnamed(a, { ...named, clientRequestId: "before" });
      expect(again.structuredContent).toMatchObject({
        taskId: (before.structuredContent as { taskId: string }).taskId,
        remoteChild: expect.anything(),
      });

      // Afterwards a retry of the one that started here does not start it there as well.
      yield* pause({});
      const retried = yield* delegateUnnamed(a, { ...named, clientRequestId: "during" });
      expect(retried.structuredContent).toMatchObject({
        taskId: (during.structuredContent as { taskId: string }).taskId,
      });
      expect(yield* Ref.get(thread.launched)).toBe(launched);
      const after = yield* delegateUnnamed(a, named);
      expect(after.structuredContent).toMatchObject({ remoteChild: expect.anything() });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a pause also keeps the tasks here that were still being decided", () =>
  Effect.gen(function* () {
    const native = yield* FetchHttpClient.Fetch;
    const asked = Promise.withResolvers<void>();
    const paused = Promise.withResolvers<void>();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
      const response = await native(input, init);
      if (body.includes('"t3_project_list"')) {
        asked.resolve();
        await paused.promise;
      }
      return response;
    };
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const { thread, a } = yield* setupDelegation({ here: { workersOn: box.environmentId } });
        const deciding = yield* Effect.all(
          Array.from({ length: 10 }, () => delegateUnnamed(a)),
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* Effect.promise(() => asked.promise);
        yield* a.settings.updateSettings({
          workerEnvironmentPaused: { [box.environmentId]: "Box is full." },
        });
        paused.resolve();
        const burst = yield* Fiber.join(deciding);
        for (const result of burst) {
          expect(result.isError, JSON.stringify(result.content)).toBe(false);
          expect(result.structuredContent).toMatchObject({
            childThreadId: expect.any(String),
            startedHere: expect.stringContaining("takes no new tasks for now: Box is full."),
          });
        }
        expect(yield* Ref.get(thread.launched)).toBeNull();
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a task whose start there was not confirmed starts nowhere else", () =>
  Effect.gen(function* () {
    const native = yield* FetchHttpClient.Fetch;
    let loseLaunch = true;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
      const response = await native(input, init);
      return loseLaunch && body.includes('"t3_thread_launch"')
        ? new Response(null, { status: 502 })
        : response;
    };
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const { thread, b, a } = yield* setupDelegation({
          here: { workersOn: box.environmentId },
        });
        const lost = yield* delegateUnnamed(a);
        expect(lost.isError).toBe(true);
        const key = /clientRequestId \\*"([^"\\]+)/.exec(JSON.stringify(lost.content))?.[1];
        expect(key).toBeDefined();
        const running = yield* Ref.get(thread.launched);
        expect(running).not.toBeNull();

        // Even once the box is out of reach, the lost launch may have started it.
        yield* Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere"));
        const cut = yield* delegateUnnamed(a, { clientRequestId: key });
        expect(cut.isError).toBe(true);
        expect((yield* a.orchestrator.getThreadProjection(parentThreadId)).subagents).toEqual([]);

        // The retry goes where the first try went, also once workers start here again, and is not
        // judged anew: a check would find no model here and keep it.
        yield* a.settings.updateSettings({
          workerEnvironmentId: null,
          workerEnvironmentNotes: { [box.environmentId]: "It has: app." },
        });
        yield* Ref.set(b.descriptor, box);
        loseLaunch = false;
        const found = yield* delegateUnnamed(a, { clientRequestId: key });
        expect(found.structuredContent).toMatchObject({ remoteChild: { threadId: running } });

        // The box knows a repeated launch only within one link, so a new link repeats none.
        loseLaunch = true;
        const target = { environmentId: box.environmentId };
        const again = { clientRequestId: "over-a-new-link", target };
        yield* delegateUnnamed(a, again);
        const second = yield* Ref.get(thread.launched);
        yield* TestClock.adjust("1 second");
        yield* linkTo(a.links, b, "full-access");
        loseLaunch = false;
        const relinked = yield* delegateUnnamed(a, again);
        expect(relinked.isError).toBe(true);
        expect(yield* Ref.get(thread.launched)).toBe(second);
      }),
    ).pipe(
      Effect.provide(NodeHttpServer.layerTest),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
      Effect.provideService(RemoteDelegation.FollowRetrySchedule, Schedule.recurs(1)),
    );
  }),
);

it.effect("a parent hears once that a machine with its tasks has gone silent", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const b = yield* serveBox(thread);
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const retries = yield* steppedRetries;
      const a = yield* makeLaptop(database, offers).pipe(
        Effect.provideService(RemoteDelegation.FollowRetrySchedule, retries.schedule),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);
      yield* Ref.set(
        thread.afterLaunch,
        Ref.set(b.descriptor, descriptorOf("environment-elsewhere", "Elsewhere")),
      );
      const { taskId } = yield* delegateToBox(a);
      const notices = a.orchestrator
        .getThreadProjection(parentThreadId)
        .pipe(
          Effect.map(({ messages }) =>
            messages.filter((message) => message.notification?.summary === "No contact with Box"),
          ),
        );
      yield* Queue.take(retries.failed);
      const tryAgainAfter = (minutes: number) =>
        TestClock.adjust(`${minutes} minutes`).pipe(
          Effect.andThen(Queue.offer(retries.retry, undefined)),
          Effect.andThen(Queue.take(retries.failed)),
        );
      yield* tryAgainAfter(9);
      expect(yield* notices).toEqual([]);
      yield* tryAgainAfter(1);
      yield* tryAgainAfter(1);
      const told = yield* notices;
      expect(told).toHaveLength(1);
      expect(told[0]?.text).toContain(taskId);

      // The report still comes once the box is back.
      yield* Ref.set(thread.reply, "Done meanwhile.");
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      yield* Ref.set(b.descriptor, box);
      yield* Queue.offer(retries.retry, undefined);
      expect(yield* taskResult(a, taskId)).toMatchObject({ result: "Done meanwhile." });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("releases only the claims on the box that a readable parent here has no task for", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* makeBoxThread;
      const core = yield* Ref.make<Orchestrator.OrchestratorV2["Service"] | null>(null);
      const b = yield* serveBox(thread, { core });
      yield* Ref.set(
        b.descriptor,
        descriptorOf(box.environmentId, box.label, { delegationClaims: true }),
      );
      const offers = yield* SubscriptionRef.make<
        ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>
      >([]);
      const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
      const sql = Context.get(database, SqlClient.SqlClient);
      const retries = yield* steppedRetries;
      const a = yield* makeLaptop(database, offers).pipe(
        Effect.provideService(RemoteDelegation.ClaimRecoveryRetrySchedule, retries.schedule),
      );
      const link = yield* linkTo(a.links, b, "full-access");
      yield* seedParent(a);

      const create = (
        orchestrator: Orchestrator.OrchestratorV2["Service"],
        threadId: ThreadId,
        parent?: ThreadId,
      ) =>
        orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`command:create:${threadId}`),
          createdBy: "agent",
          creationSource: "mcp",
          threadId,
          projectId: boxProject,
          title: threadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          ...(parent === undefined
            ? {}
            : {
                linkOrigin: { sessionId: "link", label: "Laptop" },
                delegatedFrom: {
                  environmentId: laptop.environmentId,
                  threadId: parent,
                  title: "Parent",
                },
              }),
        });
      const there = (yield* Ref.get(core))!;
      const claimed = ThreadId.make("thread:claimed");
      const linkExpiry = b.linkedSessions.pipe(
        Effect.map((sessions) => sessions[0]?.expiresAt.epochMilliseconds),
      );
      // Recovery opens the idle link's session and leaves its expiry alone. Delegating over
      // that session renews it.
      yield* TestClock.adjust("20 days");
      yield* create(there, claimed, parentThreadId);
      yield* a.remote.start().pipe(Effect.provideService(ServerActivation, undefined));
      yield* Queue.take(retries.failed);
      expect(yield* linkExpiry).toBe(link.expiresAt.epochMilliseconds);
      const delegated = yield* delegateToBox(a);
      yield* Ref.set(thread.status, "completed");
      yield* Deferred.succeed(thread.finished, undefined);
      const task = (yield* taskResult(a, delegated.taskId))!;
      expect(yield* linkExpiry).toBe(DateTime.add(link.expiresAt, { days: 20 }).epochMilliseconds);

      const deletedParent = ThreadId.make("thread:deleted-parent");
      const damagedParent = ThreadId.make("thread:damaged-parent");
      yield* create(a.orchestrator, deletedParent);
      yield* a.orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("command:delete:deleted-parent"),
        threadId: deletedParent,
      });
      yield* create(a.orchestrator, damagedParent);
      const damagedTask = NodeId.make("node:damaged-task");
      yield* a.sink.write({
        events: [
          {
            id: EventId.make("event:damaged-task"),
            type: "subagent.updated",
            threadId: damagedParent,
            occurredAt: yield* DateTime.now,
            payload: { ...task, id: damagedTask, threadId: damagedParent },
          },
        ],
      });
      yield* sql`UPDATE orchestration_v2_projection_subagents SET payload_json = '{}'
        WHERE subagent_id = ${damagedTask}`;

      const genuine = delegated.remoteChild.threadId;
      const orphaned = ThreadId.make("thread:orphaned");
      const unknown = ThreadId.make("thread:unknown");
      const recent = ThreadId.make("thread:recent");
      yield* create(there, genuine, parentThreadId);
      yield* create(there, orphaned, deletedParent);
      yield* create(there, unknown, damagedParent);
      yield* TestClock.adjust("2 hours");
      yield* create(there, recent, parentThreadId);
      const stillClaimed = Effect.filter([genuine, claimed, orphaned, unknown, recent], (id) =>
        there.getThreadShell(id).pipe(Effect.map((shell) => shell?.delegatedFrom !== undefined)),
      );

      yield* Queue.offer(retries.retry, undefined);
      yield* Queue.take(retries.failed);
      expect(yield* stillClaimed).toEqual([genuine, orphaned, unknown, recent]);
      // The recent claim may still get its record, so the box is looked at again.
      expect(yield* a.projections.hasRecoveredDelegationClaims(box.environmentId)).toBe(false);

      yield* TestClock.adjust("2 hours");
      yield* Queue.offer(retries.retry, undefined);
      yield* there
        .streamStoredEventsFrom({
          threadId: recent,
          afterSequence: 0,
          eventType: "thread.tags-updated",
        })
        .pipe(Stream.runHead);
      expect(yield* stillClaimed).toEqual([genuine, orphaned, unknown]);
    }),
  ).pipe(
    Effect.provide(NodeHttpServer.layerTest),
    // Other background work stays parked, so days pass without stepping its timers.
    Effect.provideService(ServerActivation, Effect.never),
  ),
);
