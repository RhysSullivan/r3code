import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  EventId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import {
  makeProviderSession,
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  makeCheckpoint,
  makeCheckpointScope,
  makeRollbackAdapter,
} from "../../testkit/CheckpointFixtures.ts";

const NOW = DateTime.makeUnsafe("2026-09-20T00:00:00.000Z");
const DRIVER = ProviderDriverKind.make("codex");

const initGitRepo = (cwd: string, files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const git = (...args: ReadonlyArray<string>) =>
      vcsProcess
        .run({ operation: "CheckpointRestoreSafety.test.git", command: "git", cwd, args })
        .pipe(Effect.asVoid, Effect.orDie);
    yield* fs.makeDirectory(cwd, { recursive: true });
    for (const [relativePath, content] of Object.entries(files)) {
      const target = path.join(cwd, relativePath);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, content);
    }
    yield* git("init", "-b", "main");
    yield* git("config", "core.autocrlf", "false");
    yield* git("config", "user.email", "restore-safety@test.local");
    yield* git("config", "user.name", "Restore Safety");
    yield* git("add", ".");
    yield* git("commit", "-m", "initial commit");
    return git;
  });

const makeRealGitRollbackLayer = (options: {
  readonly worktreesDir: string;
  readonly instanceId: ProviderInstanceId;
  readonly onRollbackThread?: () => Effect.Effect<void>;
}) => {
  const databaseLayer = SqlitePersistence.layerMemory;
  const serverConfigLayer = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) => ({
      ...config,
      worktreesDir: options.worktreesDir,
    })),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-restore-safety-" })),
    Layer.provide(NodeServices.layer),
  );
  const vcsProcessLayer = VcsProcess.layer.pipe(Layer.provide(NodeServices.layer));
  const vcsLayer = Layer.fresh(VcsDriverRegistry.layer).pipe(Layer.provide(vcsProcessLayer));
  const gitDriverLayer = GitVcsDriver.layer.pipe(
    Layer.provide(serverConfigLayer),
    Layer.provide(NodeServices.layer),
  );
  const workflowLayer = GitWorkflowService.layerGitOnly.pipe(
    Layer.provide(vcsLayer),
    Layer.provide(gitDriverLayer),
    Layer.provide(NodeServices.layer),
  );
  const checkpointsLayer = Layer.fresh(CheckpointService.layer).pipe(
    Layer.provide(IdAllocator.layer),
    Layer.provide(NodeCrypto.layer),
  );
  const projectStoreLayer = ProjectStore.layer.pipe(Layer.provide(databaseLayer));
  const runtimeLayer = ProviderReplayHarness.layerWithRegistry(
    { name: "checkpoint-restore-safety" },
    ProviderAdapterRegistry.layerFromAdapters([
      makeRollbackAdapter({
        instanceId: options.instanceId,
        driver: DRIVER,
        ...(options.onRollbackThread === undefined
          ? {}
          : { onRollbackThread: () => options.onRollbackThread!() }),
      }),
    ]),
    {
      databaseLayer,
      runEffectWorker: false,
      settings: {
        providerInstances: {
          [options.instanceId]: { driver: DRIVER, enabled: true },
        },
      },
    },
  ).pipe(Layer.provide(NodeCrypto.layer), Layer.provide(NodeServices.layer));

  return Layer.mergeAll(
    NodeServices.layer,
    vcsProcessLayer,
    projectStoreLayer,
    runtimeLayer,
    checkpointsLayer,
    Layer.fresh(CheckpointRollbackService.layer).pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          serverConfigLayer,
          ServerSettings.layerTest(),
          ThreadCommandExecutor.layer,
          IdAllocator.layer,
          layerNoTaskFolders,
          workflowLayer,
          projectStoreLayer,
          runtimeLayer,
          checkpointsLayer,
        ),
      ),
      Layer.provide(NodeCrypto.layer),
    ),
  ).pipe(Layer.provideMerge(NodeCrypto.layer));
};

/** A thread from when turns saved files: its checkpoint is `ready` and lists them. */
const seedRealGitRollbackThread = (input: {
  readonly prefix: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly instanceId: ProviderInstanceId;
  readonly providerThreadId: ProviderThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly scopeId: CheckpointScopeId;
  readonly checkpointId: CheckpointId;
  readonly worktreePath: string;
  readonly branch: string | null;
}) =>
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const modelSelection = { instanceId: input.instanceId, model: "test" };
    const nodeId = NodeId.make(`${input.prefix}-node-0`);
    const scope = makeCheckpointScope(input.threadId, input.scopeId, NOW, {
      nodeId,
      providerThreadId: input.providerThreadId,
      cwd: input.worktreePath,
    });
    const baselineRef = yield* CheckpointService.checkpointRefForScopeOrdinal({
      scopeId: input.scopeId,
      ordinalWithinScope: 0,
    });
    yield* projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:project:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: DateTime.formatIso(NOW),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: "Restore Project",
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: null,
        scripts: [],
        createdAt: DateTime.formatIso(NOW),
        updatedAt: DateTime.formatIso(NOW),
      },
    });
    yield* eventSink.write({
      events: [
        threadCreatedEvent(
          `seed:${input.prefix}:thread`,
          makeThread(input.threadId, NOW, {
            projectId: input.projectId,
            providerInstanceId: input.instanceId,
            modelSelection,
            worktreePath: input.worktreePath,
            branch: input.branch,
            activeProviderThreadId: input.providerThreadId,
          }),
        ),
        providerThreadUpdatedEvent(
          `seed:${input.prefix}:provider-thread`,
          makeProviderThread(input.threadId, input.providerThreadId, NOW, {
            driver: DRIVER,
            providerInstanceId: input.instanceId,
            providerSessionId: input.providerSessionId,
            nativeThreadRef: {
              driver: DRIVER,
              nativeId: `${input.prefix}-native-thread`,
              strength: "strong",
            },
          }),
        ),
        checkpointScopeCreatedEvent(`seed:${input.prefix}:scope`, scope),
        checkpointCapturedEvent(
          `seed:${input.prefix}:checkpoint`,
          makeCheckpoint(input.threadId, input.scopeId, 0, NOW, {
            id: input.checkpointId,
            nodeId,
            ref: baselineRef,
            status: "ready",
            files: [{ path: "README.md", kind: "modified", additions: 1, deletions: 0 }],
          }),
        ),
        runEvent(
          `seed:${input.prefix}:run`,
          "run.created",
          makeRun(input.threadId, RunId.make("later-run"), NOW, {
            ordinal: 1,
            providerInstanceId: input.instanceId,
            modelSelection,
            providerThreadId: input.providerThreadId,
          }),
        ),
      ],
    });
  });

it.effect.each(["nested", "ancestor", "provider", "sibling", "shared-provider"] as const)(
  "preserves overlapping workspace files, owner=%s",
  (owner) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-restore-" }),
      );
      const repoDir = path.join(parent, "repo");
      const worktreesDir = path.join(parent, "worktrees");
      const cwd = path.join(worktreesDir, "worktree");
      const nested = path.join(cwd, "nested");
      const sibling = path.join(worktreesDir, "worktree2");
      const otherFile = path.join(nested, "other-thread.txt");
      const threadId = ThreadId.make("restore-current");
      const otherId = ThreadId.make("restore-other");
      const projectId = ProjectId.make("restore-project");
      const providerThreadId = ProviderThreadId.make("restore-provider");
      const providerSessionId = ProviderSessionId.make("restore-session");
      const otherProviderThreadId = ProviderThreadId.make("restore-other-provider");
      const otherProviderSessionId = ProviderSessionId.make("restore-other-session");
      const instanceId = ProviderInstanceId.make("restore-instance");
      const checkpointId = CheckpointId.make("restore-checkpoint");
      const scopeId = CheckpointScopeId.make("restore-scope");
      let providerRollbackCalls = 0;
      const otherWorktreePath =
        owner === "ancestor" ? worktreesDir : owner === "nested" ? nested : sibling;
      const layerTest = makeRealGitRollbackLayer({
        worktreesDir,
        instanceId,
        onRollbackThread: () =>
          Effect.gen(function* () {
            providerRollbackCalls += 1;
            assert.equal(
              yield* fs.readFileString(otherFile).pipe(Effect.orDie),
              "other thread's uncommitted work",
            );
          }),
      });

      yield* Effect.gen(function* () {
        const git = yield* initGitRepo(repoDir, { "README.md": "start\n" });
        yield* fs.makeDirectory(worktreesDir, { recursive: true });
        yield* git("worktree", "add", "-b", "feature", cwd);
        yield* fs.makeDirectory(sibling, { recursive: true });

        yield* seedRealGitRollbackThread({
          prefix: "current",
          threadId,
          projectId,
          workspaceRoot: repoDir,
          instanceId,
          providerThreadId,
          providerSessionId,
          scopeId,
          checkpointId,
          worktreePath: cwd,
          branch: "feature",
        });

        yield* fs.makeDirectory(nested, { recursive: true });
        yield* fs.writeFileString(otherFile, "other thread's uncommitted work");

        const eventSink = yield* EventSink.EventSinkV2;
        yield* eventSink.write({
          events: [
            threadCreatedEvent(
              "seed:other:thread",
              makeThread(otherId, NOW, {
                projectId,
                providerInstanceId: instanceId,
                modelSelection: { instanceId, model: "test" },
                worktreePath: otherWorktreePath,
                ...(owner === "provider" || owner === "shared-provider"
                  ? { activeProviderThreadId: otherProviderThreadId }
                  : {}),
              }),
            ),
            ...(owner === "provider" || owner === "shared-provider"
              ? ([
                  {
                    id: EventId.make("seed:other:provider-session"),
                    type: "provider-session.attached",
                    threadId: otherId,
                    occurredAt: NOW,
                    payload: makeProviderSession(otherProviderSessionId, NOW, {
                      driver: DRIVER,
                      providerInstanceId: instanceId,
                      status: "running",
                      cwd: owner === "shared-provider" ? cwd : nested,
                      model: "test",
                      capabilities: {
                        ...CodexProviderCapabilities,
                        sessions: {
                          ...CodexProviderCapabilities.sessions,
                          supportsMultipleProviderThreadsPerSession: owner === "shared-provider",
                        },
                      },
                    }),
                  },
                  providerThreadUpdatedEvent(
                    "seed:other:provider-thread",
                    makeProviderThread(otherId, otherProviderThreadId, NOW, {
                      driver: DRIVER,
                      providerInstanceId: instanceId,
                      providerSessionId: otherProviderSessionId,
                      nativeThreadRef: {
                        driver: DRIVER,
                        nativeId: "restore-other-native-thread",
                        strength: "strong",
                      },
                    }),
                  ),
                ] as const)
              : []),
          ],
        });

        const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
        yield* service.execute({ threadId, providerThreadId, checkpointId, scopeId });
        assert.equal(providerRollbackCalls, 1);
        assert.equal(yield* fs.readFileString(otherFile), "other thread's uncommitted work");
      }).pipe(Effect.provide(layerTest));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { name: "an earlier rewind kept", kept: true },
  { name: "no rewind kept", kept: false },
])("a rewind with no run to discard leaves work $name running", ({ kept }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-restore-kept-" }),
    );
    const repoDir = path.join(parent, "repo");
    const worktreesDir = path.join(parent, "worktrees");
    const worktreePath = path.join(worktreesDir, "worktree");
    const readme = path.join(worktreePath, "README.md");
    const threadId = ThreadId.make("restore-kept");
    const providerThreadId = ProviderThreadId.make("restore-provider");
    const providerSessionId = ProviderSessionId.make("restore-session");
    const instanceId = ProviderInstanceId.make("restore-instance");
    const checkpointId = CheckpointId.make("restore-checkpoint");
    const scopeId = CheckpointScopeId.make("restore-scope");
    let providerRollbackCalls = 0;

    yield* Effect.gen(function* () {
      const git = yield* initGitRepo(repoDir, { "README.md": "start\n" });
      yield* fs.makeDirectory(worktreesDir, { recursive: true });
      yield* git("worktree", "add", "-b", "feature", worktreePath);
      yield* seedRealGitRollbackThread({
        prefix: "kept",
        threadId,
        projectId: ProjectId.make("restore-project"),
        workspaceRoot: repoDir,
        instanceId,
        providerThreadId,
        providerSessionId,
        scopeId,
        checkpointId,
        worktreePath,
        branch: "feature",
      });
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          runEvent(
            "seed:kept:run-discarded",
            "run.updated",
            makeRun(threadId, RunId.make("later-run"), NOW, {
              ordinal: 1,
              status: "rolled_back",
              providerInstanceId: instanceId,
              modelSelection: { instanceId, model: "test" },
              providerThreadId,
            }),
          ),
          providerThreadUpdatedEvent(
            "seed:kept:provider-thread-working",
            makeProviderThread(threadId, providerThreadId, NOW, {
              driver: DRIVER,
              providerInstanceId: instanceId,
              providerSessionId,
              nativeThreadRef: {
                driver: DRIVER,
                nativeId: "kept-native-thread",
                strength: "strong",
              },
              pendingBackgroundTasks: [{ taskId: "review", kind: "subagent" }],
              ...(kept ? { rollbackKeptBackgroundWork: true } : {}),
            }),
          ),
        ],
      });
      yield* fs.writeFileString(readme, "dirty\n");

      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      yield* service.execute({
        threadId,
        providerThreadId,
        checkpointId,
        scopeId,
      });
      assert.equal(providerRollbackCalls, 0);
      assert.equal(yield* fs.readFileString(readme), "dirty\n");
    }).pipe(
      Effect.provide(
        makeRealGitRollbackLayer({
          worktreesDir,
          instanceId,
          onRollbackThread: () =>
            Effect.sync(() => {
              providerRollbackCalls += 1;
            }),
        }),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("leaves a worktree that lost its checkout as it is", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-restore-leftover-" }),
    );
    const repoDir = path.join(parent, "repo");
    const worktreesDir = path.join(parent, "worktrees");
    const worktreePath = path.join(worktreesDir, "repo", "feature");
    const threadId = ThreadId.make("restore-leftover");
    const projectId = ProjectId.make("restore-project");
    const providerThreadId = ProviderThreadId.make("restore-provider");
    const providerSessionId = ProviderSessionId.make("restore-session");
    const instanceId = ProviderInstanceId.make("restore-instance");
    const checkpointId = CheckpointId.make("restore-checkpoint");
    const scopeId = CheckpointScopeId.make("restore-scope");
    const layerTest = makeRealGitRollbackLayer({ worktreesDir, instanceId });

    yield* Effect.gen(function* () {
      const git = yield* initGitRepo(repoDir, {
        ".gitignore": ".env.local\n",
        "README.md": "start\n",
      });
      yield* fs.makeDirectory(path.dirname(worktreePath), { recursive: true });
      yield* git("worktree", "add", "-b", "feature", worktreePath);

      yield* seedRealGitRollbackThread({
        prefix: "leftover",
        threadId,
        projectId,
        workspaceRoot: repoDir,
        instanceId,
        providerThreadId,
        providerSessionId,
        scopeId,
        checkpointId,
        worktreePath,
        branch: "feature",
      });

      // The removal that stopped partway took `.git`; the ignored file is still there.
      yield* fs.writeFileString(path.join(worktreePath, "README.md"), "dirty\n");
      yield* fs.remove(path.join(worktreePath, ".git"), { recursive: true, force: true });
      yield* fs.writeFileString(path.join(worktreePath, ".env.local"), "SECRET=1\n");

      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      yield* service.execute({
        threadId,
        providerThreadId,
        checkpointId,
        scopeId,
      });
      assert.equal(yield* fs.readFileString(path.join(worktreePath, ".env.local")), "SECRET=1\n");
      assert.equal(yield* fs.readFileString(path.join(worktreePath, "README.md")), "dirty\n");
    }).pipe(Effect.provide(layerTest));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a rewind of an old thread leaves its files and its saved snapshots alone", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-restore-old-" }),
    );
    const repoDir = path.join(parent, "repo");
    const worktreesDir = path.join(parent, "worktrees");
    const worktreePath = path.join(worktreesDir, "worktree");
    const readme = path.join(worktreePath, "README.md");
    const threadId = ThreadId.make("restore-old");
    const providerThreadId = ProviderThreadId.make("restore-provider");
    const instanceId = ProviderInstanceId.make("restore-instance");
    const checkpointId = CheckpointId.make("restore-checkpoint");
    const discardedId = CheckpointId.make("restore-discarded-checkpoint");
    const scopeId = CheckpointScopeId.make("restore-scope");
    let providerRollbackCalls = 0;

    yield* Effect.gen(function* () {
      const git = yield* initGitRepo(repoDir, { "README.md": "start\n" });
      yield* fs.makeDirectory(worktreesDir, { recursive: true });
      yield* git("worktree", "add", "-b", "feature", worktreePath);
      yield* seedRealGitRollbackThread({
        prefix: "old",
        threadId,
        projectId: ProjectId.make("restore-project"),
        workspaceRoot: repoDir,
        instanceId,
        providerThreadId,
        providerSessionId: ProviderSessionId.make("restore-session"),
        scopeId,
        checkpointId,
        worktreePath,
        branch: "feature",
      });
      const refs = yield* Effect.forEach([0, 1], (ordinalWithinScope) =>
        CheckpointService.checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope }),
      );
      yield* Effect.forEach(refs, (ref) => git("update-ref", ref, "HEAD"));
      const eventSink = yield* EventSink.EventSinkV2;
      yield* eventSink.write({
        events: [
          checkpointCapturedEvent(
            "seed:old:discarded-checkpoint",
            makeCheckpoint(threadId, scopeId, 1, NOW, {
              id: discardedId,
              runId: RunId.make("later-run"),
              appRunOrdinal: 1,
              ref: refs[1]!,
              status: "ready",
              files: [{ path: "README.md", kind: "modified", additions: 1, deletions: 1 }],
            }),
          ),
        ],
      });
      // Another Git process holds the index: a rewind that touched the checkout would fail.
      yield* fs.writeFileString(
        path.join(repoDir, ".git", "worktrees", "worktree", "index.lock"),
        "locked",
      );
      yield* fs.writeFileString(readme, "dirty\n");

      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      yield* service.execute({ threadId, providerThreadId, checkpointId, scopeId });

      assert.equal(providerRollbackCalls, 1);
      assert.equal(yield* fs.readFileString(readme), "dirty\n");
      const { runs, checkpoints } =
        yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadRecords(threadId, [
          "runs",
          "checkpoints",
        ]);
      assert.deepEqual(
        runs.map((run) => run.status),
        ["rolled_back"],
      );
      assert.deepEqual(
        checkpoints
          .toSorted((left, right) => left.ordinalWithinScope - right.ordinalWithinScope)
          .map(({ id, status }) => ({ id, status })),
        [
          { id: checkpointId, status: "ready" },
          { id: discardedId, status: "stale" },
        ],
      );
      yield* Effect.forEach(refs, (ref) => git("rev-parse", "--verify", ref));
    }).pipe(
      Effect.provide(
        makeRealGitRollbackLayer({
          worktreesDir,
          instanceId,
          onRollbackThread: () =>
            Effect.sync(() => {
              providerRollbackCalls += 1;
            }),
        }),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
