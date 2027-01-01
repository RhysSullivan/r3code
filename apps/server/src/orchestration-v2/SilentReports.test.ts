import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  type RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as SilentReports from "./SilentReports.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const REPORT = "The page is live.";

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "silent-reports" },
    ProviderAdapterRegistry.layerFromAdapters([
      {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
        openSession: () => Effect.die("No provider process needed to pass on a report"),
      } as ProviderAdapter.ProviderAdapter["Service"],
    ]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

/** A server's check. A second one is a restart. */
const silentReports = (
  verdict: string | null,
  /** What happens while the model thinks. */
  meanwhile: Effect.Effect<unknown, Orchestrator.OrchestratorV2Error> = Effect.void,
) =>
  Effect.gen(function* () {
    const asked: Array<string> = [];
    const service = yield* SilentReports.SilentReports.pipe(
      Effect.provide(SilentReports.layer),
      Effect.provideService(TextGenerators.TextGenerators, {
        runner: () =>
          Effect.succeed((request) => {
            asked.push(request.prompt);
            return Effect.orDie(meanwhile).pipe(
              Effect.andThen(
                TextGenerationOperations.decodeJsonReply(
                  request,
                  "test",
                  verdict === null ? "no idea" : JSON.stringify({ news: "It is live", verdict }),
                ),
              ),
            );
          }),
        listModels: () => Effect.die("Unexpected model search"),
      }),
    );
    return { ...service, asked };
  });

const projectionOf = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (engine) => engine.getThreadProjection(threadId));

const startChat = Effect.fnUntraced(function* (name: string) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* engine.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`create:${name}`),
    threadId,
    projectId: ProjectId.make("project:silent-reports"),
    title: name,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  yield* engine.dispatch({
    type: "message.dispatch",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`first:${name}`),
    threadId,
    messageId: MessageId.make(`first:${name}`),
    text: "Go",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
  });
  return threadId;
});

const taskOf = Effect.fnUntraced(function* (callerId: ThreadId, taskId?: NodeId) {
  const { subagents } = yield* projectionOf(callerId);
  return subagents.find(({ id }) => taskId === undefined || id === taskId)!;
});

const delegate = Effect.fnUntraced(function* (callerId: ThreadId, name = "work") {
  const engine = yield* Orchestrator.OrchestratorV2;
  const { runs, subagents: before } = yield* projectionOf(callerId);
  const run = runs.at(-1)!;
  yield* engine.dispatch({
    type: "delegated_task.request",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make(`delegate:${callerId}:${name}`),
    parentThreadId: callerId,
    parentRunId: run.id,
    parentNodeId: run.rootNodeId!,
    task: "Build the page.",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  const known = new Set(before.map(({ id }) => id));
  return (yield* projectionOf(callerId)).subagents.find(({ id }) => !known.has(id))!;
});

const write = Effect.fnUntraced(function* (task: OrchestrationV2Subagent, id: string) {
  const sink = yield* EventSink.EventSinkV2;
  yield* sink.write({
    events: [
      {
        id: EventId.make(`${id}:${task.id}`),
        type: "subagent.updated",
        threadId: task.threadId,
        nodeId: task.id,
        occurredAt: task.updatedAt,
        payload: task,
      },
    ],
  });
});

/** The end of a turn that another agent's message started on the worker. */
const endSilently = Effect.fnUntraced(function* (
  { completionWake: _, ...task }: OrchestrationV2Subagent,
  result = REPORT,
) {
  yield* TestClock.adjust("1 minute");
  const now = yield* DateTime.now;
  yield* write(
    {
      ...task,
      prompt: "Please ship it.",
      status: "completed",
      result,
      completionDelivery: { state: "disposed", observedByRunId: null, undecided: true },
      completedAt: now,
      updatedAt: now,
    },
    "silent",
  );
  return ended(yield* taskOf(task.threadId, task.id));
});

const ended = (task: OrchestrationV2Subagent) => ({
  id: EventId.make(`seen:${task.id}`),
  type: "subagent.updated" as const,
  threadId: task.threadId,
  nodeId: task.id,
  occurredAt: task.updatedAt,
  payload: task,
});

/** The tasks whose report a chat is being woken with, each time it is. */
const wakesOf = Effect.fnUntraced(function* (callerId: ThreadId) {
  const { runs } = yield* projectionOf(callerId);
  return runs.flatMap(({ delegatedCompletion }) =>
    delegatedCompletion?.disposition === "open"
      ? Array.from({ length: delegatedCompletion.nextGeneration - 1 }, () =>
          delegatedCompletion.delivery?.taskIds.join(),
        )
      : [],
  );
});

const endRun = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const run = (yield* projectionOf(threadId)).runs.find(({ id }) => id === runId)!;
  yield* sink.write({
    events: [
      {
        id: EventId.make(`end:${runId}`),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: { ...run, status: "completed", completedAt: now },
      },
    ],
  });
});

/** A chat whose turn ended while its worker went on. */
const callerWithWorker = Effect.fnUntraced(function* (name: string) {
  const caller = yield* startChat(name);
  const task = yield* delegate(caller);
  yield* endRun(caller, task.runId!);
  return { caller, task };
});

it.layer(layerTest)("a worker's turn that another agent started", (it) => {
  it.effect.each(["finished", "needs", "trouble", "no answer"])(
    "wakes the caller once when its end is a report (%s)",
    (verdict) =>
      Effect.gen(function* () {
        const { caller, task } = yield* callerWithWorker(`report-${verdict}`);
        const event = yield* endSilently(task);
        const answer = verdict === "no answer" ? null : verdict;
        const { handle, asked } = yield* silentReports(answer);
        yield* handle(event);
        yield* handle(event);
        assert.deepEqual(yield* wakesOf(caller), [task.id]);
        const woken = yield* taskOf(caller);
        assert.equal(woken.completionDelivery?.state, "claimed");
        assert.equal(woken.result, REPORT);
        // An answer that is no answer is asked for a second time.
        assert.lengthOf(asked, answer === null ? 2 : 1);

        const restarted = yield* silentReports(answer);
        yield* restarted.handle(event);
        assert.lengthOf(yield* wakesOf(caller), 1);
        assert.lengthOf(restarted.asked, 0);
      }),
  );

  it.effect.each(["step", "exchange", "heard"])("leaves the caller alone for a %s", (verdict) =>
    Effect.gen(function* () {
      const { caller, task } = yield* callerWithWorker(`talk-${verdict}`);
      const { handle, asked } = yield* silentReports(verdict);
      yield* handle(yield* endSilently(task));
      assert.lengthOf(asked, 1);
      assert.deepEqual(yield* wakesOf(caller), []);
      assert.equal((yield* taskOf(caller)).completionDelivery?.state, "disposed");
    }),
  );

  it.effect("does not ask about a wake that was dropped, or an end without a word", () =>
    Effect.gen(function* () {
      const { task } = yield* callerWithWorker("not-asked");
      const event = yield* endSilently(task);
      const { handle, asked } = yield* silentReports("finished");
      const completionDelivery = { state: "disposed" as const, observedByRunId: null };
      yield* handle({ ...event, payload: { ...event.payload, completionDelivery } });
      yield* handle({ ...event, payload: { ...event.payload, result: " " } });
      yield* handle({ ...event, payload: { ...event.payload, status: "cancelled" } });
      yield* handle({ ...event, payload: { ...event.payload, status: "running" } });
      assert.deepEqual(asked, []);
    }),
  );

  it.effect("tells the model what the caller heard from this worker, and from no other", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const caller = yield* startChat("heard");
      const task = yield* delegate(caller);
      const other = yield* delegate(caller, "other");
      for (const [sender, text, status] of [
        [task.childThreadId!, "The first half is live.", "completed"],
        [task.childThreadId!, "Still in the queue.", "pending"],
        [other.childThreadId!, "Unrelated news.", "completed"],
      ] as const) {
        const first = (yield* projectionOf(caller)).turnItems.find(
          (item) => item.type === "user_message",
        )!;
        yield* sink.write({
          events: [
            {
              id: EventId.make(`told:${text}`),
              type: "turn-item.updated",
              threadId: caller,
              occurredAt: first.updatedAt,
              payload: {
                ...first,
                id: TurnItemId.make(`told:${text}`),
                ordinal: first.ordinal + text.length,
                messageId: MessageId.make(`told:${text}`),
                senderThreadId: sender,
                status,
                text,
              },
            },
          ],
        });
      }
      const { handle, asked } = yield* silentReports("step");
      yield* handle(yield* endSilently(task));
      assert.include(asked[0], "The first half is live.");
      assert.include(asked[0], "Please ship it.");
      assert.include(asked[0], REPORT);
      assert.notInclude(asked[0], "Still in the queue.");
      assert.notInclude(asked[0], "Unrelated news.");
    }),
  );

  it.effect("does not count what still waits to be delivered as heard", () =>
    Effect.gen(function* () {
      const caller = yield* startChat("waiting");
      const task = yield* delegate(caller);
      const { completionWake: _, ...rest } = task;
      const earlier = { ...rest, status: "completed" as const, completedAt: yield* DateTime.now };
      for (const state of ["claimed", "delivered"] as const) {
        const id = NodeId.make(`${task.id}:${state}`);
        const completionDelivery = { state, observedByRunId: null };
        yield* write({ ...earlier, id, result: `Was ${state}.`, completionDelivery }, state);
      }
      const { handle, asked } = yield* silentReports("step");
      yield* handle(yield* endSilently(task));
      assert.include(asked[0], "Was delivered.");
      assert.notInclude(asked[0], "Was claimed.");
    }),
  );

  it.effect.each([
    { change: "Stop", state: "disposed" as const },
    { change: "the user settling the chat", state: "disposed" as const },
    { change: "the caller reading the result", state: "acknowledged" as const },
    { change: "the caller reading it", state: "acknowledged" as const, verdict: "heard" },
  ])("wakes nobody after $change during the check", ({ change, state, verdict = "finished" }) =>
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const caller = yield* startChat(`during-${state}-${change.length}`);
      const task = yield* delegate(caller);
      const isStop = change === "Stop";
      if (!isStop && state === "disposed") yield* endRun(caller, task.runId!);
      const commandId = CommandId.make(`during:${caller}`);
      const { handle, asked } = yield* silentReports(
        verdict,
        engine.dispatch(
          isStop
            ? { type: "thread.stop", commandId, threadId: caller }
            : state === "disposed"
              ? { type: "thread.settle", commandId, threadId: caller }
              : {
                  type: "delegated_task.completion-delivery.acknowledge",
                  commandId,
                  parentThreadId: caller,
                  taskId: task.id,
                  observedByRunId: task.runId,
                },
        ),
      );
      yield* handle(yield* endSilently(task));
      assert.lengthOf(asked, 1);
      assert.deepEqual(yield* wakesOf(caller), []);
      assert.deepEqual((yield* taskOf(caller)).completionDelivery, {
        state,
        observedByRunId: state === "acknowledged" ? task.runId : null,
      });
    }),
  );

  it.effect("wakes the caller although the first try failed", () =>
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const { caller, task } = yield* callerWithWorker("second-try");
      const event = yield* endSilently(task);
      const failed = yield* Deferred.make<void>();
      let tries = 0;
      const { handle } = yield* silentReports("finished").pipe(
        Effect.provideService(Orchestrator.OrchestratorV2, {
          ...engine,
          dispatch: (command) =>
            Effect.suspend(() =>
              ++tries === 1
                ? Deferred.succeed(failed, undefined).pipe(
                    Effect.andThen(
                      new Orchestrator.OrchestratorDispatchError({
                        commandId: command.commandId,
                        commandType: command.type,
                        cause: "The database was busy",
                      }),
                    ),
                  )
                : engine.dispatch(command),
            ),
        }),
      );
      const checked = yield* Effect.forkChild(handle(event), { startImmediately: true });
      yield* Deferred.await(failed);
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(checked);
      assert.lengthOf(yield* wakesOf(caller), 1);
    }),
  );

  it.effect("wakes a settled worker, but not a chat the user settled", () =>
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const { caller, task } = yield* callerWithWorker("settled");
      const worker = (yield* callerWithWorker("settled-worker")).task.childThreadId!;
      const nested = yield* delegate(worker);
      yield* endRun(worker, nested.runId!);
      for (const threadId of [caller, worker]) {
        yield* engine.dispatch({
          type: "thread.settle",
          commandId: CommandId.make(`settle:${threadId}`),
          threadId,
        });
      }
      const { handle, asked } = yield* silentReports("finished");
      yield* handle(yield* endSilently(nested));
      yield* handle(yield* endSilently(task));
      assert.lengthOf(asked, 1);
      assert.lengthOf(yield* wakesOf(worker), 1);
      assert.deepEqual(yield* wakesOf(caller), []);
      assert.equal((yield* projectionOf(caller)).thread.settledOverride, "settled");
      assert.isUndefined((yield* taskOf(caller)).completionDelivery?.undecided);
    }),
  );

  it.effect("wakes a chat that was stopped before the other agent wrote", () =>
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const caller = yield* startChat("stopped");
      const task = yield* delegate(caller);
      yield* engine.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop:stopped"),
        threadId: caller,
      });
      yield* endRun(caller, task.runId!);
      const { handle } = yield* silentReports("finished");
      yield* handle(yield* endSilently(yield* taskOf(caller)));
      assert.lengthOf(yield* wakesOf(caller), 1);
    }),
  );

  it.effect("is looked at as it ends, and after a restart that cut the check off", () =>
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const before = yield* callerWithWorker("before-restart");
      const after = yield* callerWithWorker("after-restart");
      yield* endSilently(before.task);
      const awaitWake = ({ caller }: { readonly caller: ThreadId }) =>
        engine.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "subagent.updated" &&
              event.threadId === caller &&
              event.payload.completionDelivery?.state === "claimed",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped({ startImmediately: true }),
        );
      const first = yield* awaitWake(before);
      const second = yield* awaitWake(after);
      const { start } = yield* silentReports("finished");
      yield* start();
      yield* Fiber.join(first);
      yield* endSilently(after.task);
      yield* Fiber.join(second);
      assert.lengthOf(yield* wakesOf(before.caller), 1);
      assert.lengthOf(yield* wakesOf(after.caller), 1);
    }).pipe(Effect.scoped),
  );
});
