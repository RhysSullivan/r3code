import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointCaptureService from "./CheckpointCaptureService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import {
  makeProviderThread,
  makeRun,
  makeThread,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  makeCheckpoint,
  makeCheckpointScope,
  makeRootTurnNode,
} from "../../testkit/CheckpointFixtures.ts";

const layerProjectionStoreTest = (() => {
  const databaseLayer = SqlitePersistence.layerMemory;
  const runtimeLayer = ProviderReplayHarness.layerWithRegistry(
    { name: "checkpoint-capture-service" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer, runEffectWorker: false },
  );
  return Layer.mergeAll(
    databaseLayer,
    runtimeLayer,
    IdAllocator.layer,
    ThreadCommandExecutor.layer,
    ThreadManagement.layer.pipe(
      Layer.provide(
        Layer.mergeAll(runtimeLayer, CommandReceiptStore.layer, ServerSettings.layerTest({})),
      ),
      Layer.provide(databaseLayer),
    ),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeCrypto.layer, NodeServices.layer)));
})();

const observeEventSink = (
  realSink: EventSink.EventSinkV2["Service"],
  onCommit?: (events: ReadonlyArray<OrchestrationV2DomainEvent>) => Effect.Effect<void>,
) =>
  Layer.succeed(EventSink.EventSinkV2, {
    ...realSink,
    commitCommand: (input) =>
      realSink
        .commitCommand(input)
        .pipe(Effect.tap(() => (onCommit === undefined ? Effect.void : onCommit(input.events)))),
  });

const decoratedCheckpointServiceLayer = (
  overrides: Partial<CheckpointService.CheckpointServiceV2["Service"]>,
) =>
  Layer.effect(
    CheckpointService.CheckpointServiceV2,
    Effect.map(CheckpointService.CheckpointServiceV2, (base) =>
      CheckpointService.CheckpointServiceV2.of({
        ...base,
        ...overrides,
      }),
    ),
  ).pipe(
    Layer.provide(
      Layer.fresh(CheckpointService.layer).pipe(
        Layer.provide(IdAllocator.layer),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
  );

const projectId = ProjectId.make("project:checkpoint-capture-delegated");

const seedCaptureContext = (input: {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run;
  readonly rootNodeId: NodeId;
  readonly scopeId: CheckpointScopeId;
  readonly providerThreadId: ProviderThreadId;
  readonly now: DateTime.Utc;
  readonly nodeStatus?:
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "cancelled"
    | "failed";
  readonly nodeCompletedAt?: DateTime.Utc | null;
  readonly readyBaseline?: ReturnType<typeof makeCheckpoint>;
}) =>
  Effect.gen(function* () {
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const node = makeRootTurnNode(
      input.threadId,
      input.run.id,
      input.rootNodeId,
      input.scopeId,
      input.providerThreadId,
      input.now,
      {
        status: input.nodeStatus ?? "completed",
        ...(input.nodeCompletedAt !== undefined ? { completedAt: input.nodeCompletedAt } : {}),
      },
    );
    const scope = makeCheckpointScope(input.threadId, input.scopeId, input.now, {
      runId: input.run.id,
      nodeId: input.rootNodeId,
      providerThreadId: input.providerThreadId,
    });
    const events: Array<OrchestrationV2DomainEvent> = [
      threadCreatedEvent(
        `event:${input.key}:thread`,
        makeThread(input.threadId, input.now, { projectId }),
      ),
      runEvent(`event:${input.key}:run`, "run.updated", input.run, input.now),
      nodeUpdatedEvent(`event:${input.key}:node`, node, input.now),
      providerThreadUpdatedEvent(
        `event:${input.key}:provider-thread`,
        makeProviderThread(input.threadId, input.providerThreadId, input.now, {
          ownerNodeId: input.rootNodeId,
          lastRunOrdinal: input.run.ordinal,
        }),
      ),
      checkpointScopeCreatedEvent(`event:${input.key}:scope`, scope, input.now),
      ...(input.readyBaseline === undefined
        ? []
        : [checkpointCapturedEvent(`event:${input.key}:baseline`, input.readyBaseline, input.now)]),
    ];
    yield* Effect.forEach(events, (event) => projectionStore.apply(event));
    return { node, scope };
  });

it.layer(layerProjectionStoreTest)("CheckpointCaptureServiceV2", (it) => {
  it.effect.each([{ ordinal: 1 }, { ordinal: 128 }])(
    "captures without decoding history or losing newer delegated completion, ordinal=$ordinal",
    ({ ordinal }) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(`thread:checkpoint-capture-delegated:${ordinal}`);
        const runId = RunId.make(`run:checkpoint-capture-delegated:${ordinal}`);
        const scopeId = CheckpointScopeId.make(`scope:checkpoint-capture-delegated:${ordinal}`);
        const rootNodeId = NodeId.make(`node:checkpoint-capture-delegated-root:${ordinal}`);
        const taskId = NodeId.make(`node:checkpoint-capture-task:${ordinal}`);
        const deliveryMessageId = MessageId.make(`message:checkpoint-capture-delivery:${ordinal}`);
        const providerThreadId = ProviderThreadId.make(
          `provider-thread:checkpoint-capture-delegated:${ordinal}`,
        );
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const later = DateTime.add(now, { seconds: 1 });

        const staleRun: OrchestrationV2Run = makeRun(threadId, runId, now, {
          ordinal,
          providerThreadId,
          rootNodeId,
          status: "completed",
          completedAt: now,
          delegatedCompletion: { disposition: "open", nextGeneration: 1, delivery: null },
        });
        const newerCohort = {
          disposition: "open" as const,
          nextGeneration: 2,
          delivery: { generation: 1, messageId: deliveryMessageId, taskIds: [taskId] },
        };
        const readyBaseline = makeCheckpoint(threadId, scopeId, 0, now, {
          id: CheckpointId.make(`checkpoint:baseline-0:${ordinal}`),
          nodeId: rootNodeId,
          ref: CheckpointRef.make(`checkpoint-ref:baseline-0:${ordinal}`),
        });
        const captured = makeCheckpoint(threadId, scopeId, ordinal, now, {
          id: CheckpointId.make(`checkpoint:captured-${ordinal}`),
          runId,
          nodeId: rootNodeId,
          parentCheckpointId: readyBaseline.id,
          appRunOrdinal: ordinal,
          ref: CheckpointRef.make(`checkpoint-ref:captured-${ordinal}`),
        });

        yield* seedCaptureContext({
          key: `delegated-${ordinal}`,
          threadId,
          run: staleRun,
          rootNodeId,
          scopeId,
          providerThreadId,
          now,
          readyBaseline,
        });
        const sql = yield* SqlClient.SqlClient;
        if (ordinal > 1) {
          yield* sql`WITH RECURSIVE history(ordinal) AS (
            SELECT 1 UNION ALL SELECT ordinal + 1 FROM history WHERE ordinal < ${ordinal - 1}
          )
          INSERT INTO orchestration_v2_projection_checkpoints
            (checkpoint_id, thread_id, scope_id, node_id, ordinal_within_scope, status,
              captured_at, payload_json)
          SELECT 'checkpoint:history:' || ordinal, ${threadId}, ${scopeId}, ${rootNodeId},
            ordinal, 'ready', ${DateTime.formatIso(now)}, '{}' FROM history`;
        }
        const baselineContext = yield* projectionStore.getCheckpointCaptureContext(
          threadId,
          { runId, scopeId },
          { preservedCheckpoints: "baselines" },
        );
        assert.deepEqual(
          [...baselineContext.preservedCheckpointOrdinals].toSorted((a, b) => a - b),
          ordinal === 1 ? [0] : [0, ordinal - 1],
        );
        yield* sql`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json)
          VALUES ('obsolete-history', ${threadId}, ${runId}, ${rootNodeId}, NULL, NULL,
            NULL, 1, 'assistant_message', 'completed', ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        yield* sql`UPDATE orchestration_v2_projection_checkpoints
          SET payload_json = json_set(payload_json, '$.files', 'obsolete file summary')
          WHERE checkpoint_id = ${readyBaseline.id}`;
        assert.equal(
          (yield* Effect.exit(projectionStore.getThreadProjection(threadId)))._tag,
          "Failure",
        );

        const realEventSink = yield* EventSink.EventSinkV2;
        const committed = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
        const layerCapture = Layer.fresh(CheckpointCaptureService.layer).pipe(
          Layer.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              decoratedCheckpointServiceLayer({
                materializeBaselineCheckpoint: () =>
                  Effect.die("baseline materialization must be skipped when ordinal 0 is ready"),
                capture: () => Effect.succeed(captured),
              }),
              observeEventSink(realEventSink, (events) => Ref.set(committed, events)),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* CheckpointCaptureService.CheckpointCaptureServiceV2;
          const incomplete = yield* service
            .execute({ threadId, runId, scopeId: CheckpointScopeId.make("missing-scope") })
            .pipe(Effect.flip);
          assert.instanceOf(incomplete, CheckpointCaptureService.CheckpointCaptureExecutionError);
          yield* service.execute({ threadId, runId, scopeId });

          const events = yield* Ref.get(committed);
          const runUpdated = events.find((event) => event.type === "run.updated");
          assert.isDefined(runUpdated);
          if (runUpdated?.type !== "run.updated") return;
          // The run completed when its provider turn ended; capture only attaches the checkpoint.
          assert.equal(runUpdated.payload.status, "completed");
          assert.deepEqual(runUpdated.payload.completedAt, now);
          assert.isFalse(events.some((event) => event.type === "node.updated"));
          assert.equal(runUpdated.payload.checkpointId, captured.id);
          assert.isUndefined(
            runUpdated.payload.delegatedCompletion,
            "checkpoint capture must omit delegatedCompletion so ProjectionStore can keep a newer cohort",
          );

          yield* projectionStore.apply(
            runEvent(
              `event:delegated-${ordinal}:newer-cohort`,
              "run.updated",
              { ...staleRun, delegatedCompletion: newerCohort },
              later,
            ),
          );
          yield* projectionStore.apply(runUpdated);

          const projectedRun = (yield* projectionStore.getCheckpointCaptureContext(threadId, {
            runId,
            scopeId,
          })).run;
          assert.isDefined(projectedRun);
          assert.equal(projectedRun?.status, "completed");
          assert.equal(projectedRun?.checkpointId, runUpdated.payload.checkpointId);
          assert.deepEqual(projectedRun?.delegatedCompletion, newerCohort);
          assert.equal(projectedRun?.delegatedCompletion?.delivery?.messageId, deliveryMessageId);
          assert.deepEqual(projectedRun?.delegatedCompletion?.delivery?.taskIds, [taskId]);
          yield* Ref.set(committed, []);
          yield* service.execute({ threadId, runId, scopeId });
          assert.deepEqual(yield* Ref.get(committed), []);
        }).pipe(Effect.provide(layerCapture));
      }),
  );

  // Stop can be accepted while the provider's terminal is being written: the run then has a
  // stored request and no result, and capture settles it without moving an end already stored.
  it.effect.each(["waiting", "cancelled"] as const)("interrupts a stopped %s run", (status) =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const now = yield* DateTime.now;
      const endedAt = status === "waiting" ? null : now;
      const stopThreadId = ThreadId.make(`thread:checkpoint-capture-stop-race-${status}`);
      const stopRunId = RunId.make(`run:checkpoint-capture-stop-race-${status}`);
      const stopScopeId = CheckpointScopeId.make(`scope:checkpoint-capture-stop-race-${status}`);
      const stopRootNodeId = NodeId.make(`node:checkpoint-capture-stop-race-${status}-root`);
      const stopProviderThreadId = ProviderThreadId.make(`provider-thread:stop-race-${status}`);
      const baseline = makeCheckpoint(stopThreadId, stopScopeId, 0, now, {
        id: CheckpointId.make(`checkpoint:stop-race-${status}-baseline-0`),
        nodeId: stopRootNodeId,
        ref: CheckpointRef.make(`checkpoint-ref:stop-race-${status}-baseline-0`),
      });

      yield* seedCaptureContext({
        key: `stop-race-${status}`,
        threadId: stopThreadId,
        run: makeRun(stopThreadId, stopRunId, now, {
          providerThreadId: stopProviderThreadId,
          rootNodeId: stopRootNodeId,
          status,
          completedAt: endedAt,
        }),
        rootNodeId: stopRootNodeId,
        scopeId: stopScopeId,
        providerThreadId: stopProviderThreadId,
        now,
        nodeStatus: status,
        nodeCompletedAt: endedAt,
        readyBaseline: baseline,
      });
      yield* projectionStore.apply(
        turnItemUpdatedEvent(`event:stop-race-${status}:interrupt-request`, {
          id: ids.derive.runSignalTurnItem({ runId: stopRunId, signal: "interrupt-request" }),
          threadId: stopThreadId,
          runId: stopRunId,
          nodeId: stopRootNodeId,
          providerThreadId: stopProviderThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: "Interrupt requested",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "run_interrupt_request",
          message: "Stopped by user",
        }),
      );

      const realEventSink = yield* EventSink.EventSinkV2;
      const committed = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
      const layerCapture = Layer.fresh(CheckpointCaptureService.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            decoratedCheckpointServiceLayer({
              materializeBaselineCheckpoint: () => Effect.die("the baseline is already ready"),
              capture: () =>
                Effect.succeed(
                  makeCheckpoint(stopThreadId, stopScopeId, 1, now, {
                    id: CheckpointId.make(`checkpoint:stop-race-${status}-captured-1`),
                    runId: stopRunId,
                    nodeId: stopRootNodeId,
                    parentCheckpointId: baseline.id,
                    appRunOrdinal: 1,
                    ref: CheckpointRef.make(`checkpoint-ref:stop-race-${status}-captured-1`),
                  }),
                ),
            }),
            observeEventSink(realEventSink, (events) => Ref.set(committed, events)),
          ),
        ),
      );

      yield* TestClock.adjust("8 seconds");
      const settledAt = endedAt ?? (yield* DateTime.now);
      yield* CheckpointCaptureService.CheckpointCaptureServiceV2.use((service) =>
        service.execute({ threadId: stopThreadId, runId: stopRunId, scopeId: stopScopeId }),
      ).pipe(Effect.provide(layerCapture));

      const events = yield* Ref.get(committed);
      const settled = events.flatMap((event) =>
        event.type === "run.updated" ||
        event.type === "node.updated" ||
        (event.type === "turn-item.updated" && event.payload.type === "run_interrupt_result")
          ? [[event.type, event.payload.status, event.payload.completedAt]]
          : [],
      );
      assert.deepEqual(settled, [
        ["turn-item.updated", "interrupted", settledAt],
        ["run.updated", "interrupted", settledAt],
        ["node.updated", "interrupted", settledAt],
      ]);
    }).pipe(Effect.provide(IdAllocator.layer)),
  );

  // A stopped run is captured after it ends; by then the next root run, dispatched or queued, may
  // have re-created the thread's one root scope with its own node and time.
  it.effect("attributes the baselines a late capture materializes to the stopped run", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const requestedAt = yield* DateTime.now;
      const stoppedAt = DateTime.add(requestedAt, { seconds: 1 });
      const rescopedAt = DateTime.add(requestedAt, { seconds: 2 });
      const lateThreadId = ThreadId.make("thread:checkpoint-capture-late-2");
      const lateRunId = RunId.make("run:checkpoint-capture-late-2");
      const lateRootNodeId = NodeId.make("node:checkpoint-capture-late-2-root");
      const lateScopeId = CheckpointScopeId.make("scope:checkpoint-capture-late-2");
      const lateProviderThreadId = ProviderThreadId.make(
        "provider-thread:checkpoint-capture-late-2",
      );

      yield* seedCaptureContext({
        key: "late-2",
        threadId: lateThreadId,
        run: makeRun(lateThreadId, lateRunId, requestedAt, {
          ordinal: 2,
          providerThreadId: lateProviderThreadId,
          rootNodeId: lateRootNodeId,
          status: "interrupted",
          completedAt: stoppedAt,
        }),
        rootNodeId: lateRootNodeId,
        scopeId: lateScopeId,
        providerThreadId: lateProviderThreadId,
        now: requestedAt,
        nodeStatus: "interrupted",
        nodeCompletedAt: stoppedAt,
      });
      yield* projectionStore.apply(
        checkpointScopeCreatedEvent(
          "event:late-2:scope-of-next-run",
          makeCheckpointScope(lateThreadId, lateScopeId, rescopedAt, {
            runId: RunId.make("run:checkpoint-capture-late-2-next"),
            nodeId: NodeId.make("node:checkpoint-capture-late-2-next-root"),
            providerThreadId: lateProviderThreadId,
          }),
          rescopedAt,
        ),
      );

      const realEventSink = yield* EventSink.EventSinkV2;
      const committed = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
      const layerCapture = Layer.fresh(CheckpointCaptureService.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            Layer.fresh(CheckpointService.layer).pipe(Layer.provide(IdAllocator.layer)),
            observeEventSink(realEventSink, (events) => Ref.set(committed, events)),
          ),
        ),
      );
      yield* CheckpointCaptureService.CheckpointCaptureServiceV2.use((service) =>
        service.execute({ threadId: lateThreadId, runId: lateRunId, scopeId: lateScopeId }),
      ).pipe(Effect.provide(layerCapture));

      const baselines = (yield* Ref.get(committed)).flatMap((event) =>
        event.type === "checkpoint.captured" && event.payload.runId === null ? [event] : [],
      );
      assert.deepEqual(
        baselines.map((event) => event.payload.ordinalWithinScope),
        [0, 1],
      );
      for (const baseline of baselines) {
        assert.equal(baseline.nodeId, lateRootNodeId);
        assert.equal(baseline.payload.nodeId, lateRootNodeId);
        assert.deepEqual(baseline.payload.capturedAt, requestedAt);
      }
      const { checkpoints } = yield* projectionStore.getThreadRecords(lateThreadId, [
        "checkpoints",
      ]);
      assert.deepEqual(
        checkpoints
          .toSorted((left, right) => left.ordinalWithinScope - right.ordinalWithinScope)
          .map(({ runId, status, files }) => ({ runId, status, files })),
        [
          { runId: null, status: "missing", files: [] },
          { runId: null, status: "missing", files: [] },
          { runId: lateRunId, status: "missing", files: [] },
        ],
      );
    }),
  );

  it.effect("records the checkpoint and keeps a run cancelled when cancelled during capture", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const now = yield* DateTime.now;
      const cancelledAt = DateTime.add(now, { seconds: 1 });
      const cancelledThreadId = ThreadId.make("thread:checkpoint-capture-cancelled");
      const cancelledRunId = RunId.make("run:checkpoint-capture-cancelled");
      const cancelledScopeId = CheckpointScopeId.make("scope:checkpoint-capture-cancelled");
      const cancelledRootNodeId = NodeId.make("node:checkpoint-capture-cancelled-root");
      const cancelledProviderThreadId = ProviderThreadId.make(
        "provider-thread:checkpoint-capture-cancelled",
      );
      const waitingRun = makeRun(cancelledThreadId, cancelledRunId, now, {
        providerThreadId: cancelledProviderThreadId,
        rootNodeId: cancelledRootNodeId,
        status: "waiting",
      });
      const baseline = makeCheckpoint(cancelledThreadId, cancelledScopeId, 0, now, {
        id: CheckpointId.make("checkpoint:cancelled-baseline-0"),
        nodeId: cancelledRootNodeId,
        ref: CheckpointRef.make("checkpoint-ref:cancelled-baseline-0"),
      });
      const { node: waitingNode } = yield* seedCaptureContext({
        key: "cancelled",
        threadId: cancelledThreadId,
        run: waitingRun,
        rootNodeId: cancelledRootNodeId,
        scopeId: cancelledScopeId,
        providerThreadId: cancelledProviderThreadId,
        now,
        nodeStatus: "waiting",
        readyBaseline: baseline,
      });

      const applyCancelled = Effect.gen(function* () {
        yield* projectionStore.apply(
          runEvent(
            "event:cancelled:run-cancelled",
            "run.updated",
            { ...waitingRun, status: "cancelled", completedAt: cancelledAt },
            cancelledAt,
          ),
        );
        yield* projectionStore.apply(
          nodeUpdatedEvent(
            "event:cancelled:node-cancelled",
            { ...waitingNode, status: "cancelled", completedAt: cancelledAt },
            cancelledAt,
          ),
        );
      }).pipe((effect) => threadCommands.withLock(cancelledThreadId, effect));

      const captured = makeCheckpoint(cancelledThreadId, cancelledScopeId, 1, cancelledAt, {
        id: CheckpointId.make("checkpoint:cancelled-captured-1"),
        runId: cancelledRunId,
        nodeId: cancelledRootNodeId,
        parentCheckpointId: baseline.id,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("checkpoint-ref:cancelled-captured-1"),
      });
      const realEventSink = yield* EventSink.EventSinkV2;
      const commits = yield* Ref.make(0);
      const layerCapture = Layer.fresh(CheckpointCaptureService.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            decoratedCheckpointServiceLayer({
              materializeBaselineCheckpoint: () =>
                Effect.die("baseline materialization must be skipped when ordinal 0 is ready"),
              capture: () => applyCancelled.pipe(Effect.as(captured), Effect.orDie),
            }),
            observeEventSink(realEventSink, () => Ref.update(commits, (count) => count + 1)),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const service = yield* CheckpointCaptureService.CheckpointCaptureServiceV2;
        yield* service.execute({
          threadId: cancelledThreadId,
          runId: cancelledRunId,
          scopeId: cancelledScopeId,
        });
        yield* service.execute({
          threadId: cancelledThreadId,
          runId: cancelledRunId,
          scopeId: cancelledScopeId,
        });
      }).pipe(Effect.provide(layerCapture));

      assert.equal(yield* Ref.get(commits), 1);
      const projected = yield* projectionStore.getCheckpointCaptureContext(cancelledThreadId, {
        runId: cancelledRunId,
        scopeId: cancelledScopeId,
      });
      assert.equal(projected.run?.status, "cancelled");
      assert.equal(projected.run?.checkpointId, captured.id);
      const completedAt = projected.run?.completedAt;
      assert.equal(
        completedAt ? DateTime.formatIso(completedAt) : completedAt,
        DateTime.formatIso(cancelledAt),
      );
    }),
  );
});
