import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DelegatedFrom,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import type { LinkedMessage } from "../peer/linkedMessage.ts";
import * as PeerMessages from "../peer/PeerMessages.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TopicProjectStore from "../topicProjects/TopicProjectStore.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ReportStandIn from "./ReportStandIn.ts";

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const box = EnvironmentId.make("environment:box");
const REPORT = "All 412 tests pass.";

const layerDatabase = SqlitePersistence.layerMemory;
const layerProjections = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provide(layerDatabase),
);
const layerTest = Layer.mergeAll(
  layerDatabase,
  layerProjections,
  CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionMaintenance.layer.pipe(Layer.provide(layerProjections), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "report-stand-in" },
    ProviderAdapterRegistry.layerFromAdapters([
      {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
        openSession: () => Effect.die("No provider process needed to hand on a report"),
      } as ProviderAdapter.ProviderAdapter["Service"],
    ]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const layerProjects = TopicProjectStore.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-report-stand-in-" })),
  Layer.provide(NodeServices.layer),
  Layer.fresh,
);

type Project = Pick<TopicProjectStore.TopicProjectRecord, "coordinatorThreadId" | "threadIds">;

/** A server's stand-in, and what it sent to linked environments. A second one is a restart. */
const standIn = (
  projects: ReadonlyArray<Project> = [],
  answer: (message: LinkedMessage) => Effect.Effect<void, OrchestratorMcpFailure> = () =>
    Effect.void,
) =>
  Effect.gen(function* () {
    const linked: Array<LinkedMessage> = [];
    const stored = yield* Layer.build(layerProjects);
    const store = Context.get(stored, TopicProjectStore.TopicProjectStore);
    for (const [index, { coordinatorThreadId, threadIds }] of projects.entries()) {
      const { slug } = yield* store.create({ name: `Project ${index}` });
      yield* store.update(slug, { coordinatorThreadId });
      for (const threadId of threadIds) yield* store.assignThread(slug, threadId);
    }
    const service = yield* ReportStandIn.ReportStandIn.pipe(
      Effect.provide(
        ReportStandIn.layer.pipe(
          Layer.provide(Layer.succeedContext(stored)),
          Layer.provide(
            Layer.succeed(PeerMessages.PeerMessages, {
              send: (message) =>
                answer(message).pipe(Effect.tap(() => Effect.sync(() => linked.push(message)))),
            }),
          ),
        ),
      ),
    );
    return { ...service, linked };
  });

const startChat = (name: string, delegatedFrom?: OrchestrationV2DelegatedFrom) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      ...(delegatedFrom && { linkOrigin: { sessionId: "link", label: "Home" }, delegatedFrom }),
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId: ProjectId.make("project:report-stand-in"),
      title: name,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* orchestrator.dispatch({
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

const firstRun = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
  });

const taskOf = (parentThreadId: ThreadId, taskId?: NodeId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { subagents } = yield* orchestrator.getThreadProjection(parentThreadId);
    return taskId === undefined ? subagents[0]! : subagents.find(({ id }) => id === taskId)!;
  });

/** Work that `parentThreadId` gives to a thread on this machine. */
const delegateHere = (parentThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const run = yield* firstRun(parentThreadId);
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      createdBy: "agent",
      creationSource: "mcp",
      commandId: CommandId.make(`delegate:${parentThreadId}`),
      parentThreadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task: "Run the suite.",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
    });
    return yield* taskOf(parentThreadId);
  });

/** Work that `parentThreadId` gives to a thread on the box. */
const delegateThere = (parentThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const run = yield* firstRun(parentThreadId);
    yield* orchestrator.dispatch({
      type: "delegated_task.remote.request",
      commandId: CommandId.make(`delegate:${parentThreadId}`),
      parentThreadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task: "Run the suite there.",
      driver: ProviderDriverKind.make("remote"),
      modelSelection,
      remoteChild: {
        environmentId: box,
        threadId: ThreadId.make(`${parentThreadId}:there`),
        label: "Box",
      },
      completionWake: "always",
    });
    return yield* taskOf(parentThreadId);
  });

const finishThere = (task: OrchestrationV2Subagent, remoteResultRunId?: RunId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* TestClock.adjust("1 minute");
    yield* orchestrator.dispatch({
      type: "delegated_task.remote.complete",
      commandId: CommandId.make(`finish:${task.id}`),
      parentThreadId: task.threadId,
      taskId: task.id,
      status: "completed",
      result: REPORT,
      stoppedThere: "ran-out",
      ...(remoteResultRunId === undefined ? {} : { remoteResultRunId }),
    });
    return yield* taskOf(task.threadId, task.id);
  });

/** A report that waits to be read by the chat that gave the work. */
const finishHere = (task: OrchestrationV2Subagent) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    yield* TestClock.adjust("1 minute");
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make(`finish:${task.id}`),
          type: "subagent.updated",
          threadId: task.threadId,
          nodeId: task.id,
          occurredAt: now,
          payload: {
            ...task,
            status: "completed",
            result: REPORT,
            completionDelivery: { state: "pending", observedByRunId: null },
            completedAt: now,
            updatedAt: now,
          },
        },
      ],
    });
  });

const remove = (type: "thread.archive" | "thread.delete", threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* TestClock.adjust("1 minute");
    yield* orchestrator.dispatch({
      type,
      commandId: CommandId.make(`${type}:${threadId}`),
      threadId,
    });
  });

/** Writes that a chat is gone, for one that may not be archived while its workers are open. */
const markGone = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    yield* TestClock.adjust("1 minute");
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make(`gone:${threadId}`),
          type: "thread.archived",
          threadId,
          occurredAt: now,
          payload: { ...thread, archivedAt: now, updatedAt: now },
        },
      ],
    });
  });

const ended = (task: OrchestrationV2Subagent) => ({
  id: EventId.make(`seen:${task.id}`),
  type: "subagent.updated" as const,
  threadId: task.threadId,
  nodeId: task.id,
  occurredAt: task.updatedAt,
  payload: task,
});

/** What a chat was told by the stand-in. */
const heardBy = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { messages } = yield* orchestrator.getThreadProjection(threadId);
    return messages.filter(
      ({ id }) =>
        id.startsWith("message:report-stand-in:") ||
        id.startsWith(Orchestrator.TELL_USER_MESSAGE_PREFIX),
    );
  });

const awaitHeard = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "message.updated" &&
          event.threadId === threadId &&
          event.payload.id.startsWith("message:report-stand-in:"),
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped({ startImmediately: true }),
    );
  });

it.layer(layerTest)("a report whose own chat is gone", (it) => {
  it.effect("goes to the next living chat above, before the project's main chat", () =>
    Effect.gen(function* () {
      const top = yield* startChat("above-top");
      const captain = yield* startChat("above-captain");
      const gone = (yield* delegateHere(top)).childThreadId!;
      const between = (yield* delegateHere(gone)).childThreadId!;
      const task = yield* delegateThere(between);
      yield* markGone(gone);
      yield* remove("thread.archive", between);
      const { handle, linked } = yield* standIn([
        { coordinatorThreadId: captain, threadIds: [between] },
      ]);
      yield* handle(ended(yield* finishThere(task)));

      const [message, ...more] = yield* heardBy(top);
      assert.deepEqual(more, []);
      assert.include(message?.text, REPORT);
      assert.include(message?.text, "was archived or deleted before it read the report");
      assert.include(message?.text, `environmentId ${box}`);
      assert.equal(message?.createdBy, "agent");
      assert.equal(message?.notification?.outcome, "completed");
      assert.deepEqual(yield* heardBy(captain), []);
      assert.deepEqual(yield* heardBy(gone), []);
      assert.deepEqual(linked, []);
    }),
  );

  it.effect("goes to the project's main chat when none above lives", () =>
    Effect.gen(function* () {
      const captain = yield* startChat("project-captain");
      const other = yield* startChat("project-other");
      const chat = yield* startChat("project-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.archive", chat);
      const { handle, linked } = yield* standIn([
        { coordinatorThreadId: other, threadIds: [] },
        { coordinatorThreadId: captain, threadIds: [chat] },
      ]);
      yield* handle(ended(yield* finishThere(task)));
      assert.lengthOf(yield* heardBy(captain), 1);
      assert.deepEqual(yield* heardBy(other), []);
      assert.deepEqual(linked, []);
    }),
  );

  it.effect("goes there too when it still waited to be read as the chat was archived", () =>
    Effect.gen(function* () {
      const captain = yield* startChat("waiting-captain");
      const chat = yield* startChat("waiting-chat");
      const task = yield* delegateHere(chat);
      yield* finishHere(task);
      const { start } = yield* standIn([{ coordinatorThreadId: captain, threadIds: [chat] }]);
      yield* start();
      const heard = yield* awaitHeard(captain);
      yield* remove("thread.archive", chat);
      yield* Fiber.join(heard);
      const [message] = yield* heardBy(captain);
      assert.include(message?.text, REPORT);
      assert.include(message?.text, `threadId ${task.childThreadId}`);
      assert.deepEqual(yield* heardBy(task.childThreadId!), []);
    }).pipe(Effect.scoped),
  );

  it.effect("comes back to a worker here when no chat is left, and it tells the user", () =>
    Effect.gen(function* () {
      const chat = yield* startChat("worker-chat");
      const task = yield* delegateHere(chat);
      yield* finishHere(task);
      yield* remove("thread.archive", chat);
      const { handle } = yield* standIn();
      yield* handle(ended(yield* taskOf(chat)));
      const [message] = yield* heardBy(task.childThreadId!);
      assert.include(message?.text, "tell them yourself now: call `send_to_user` with `mention`");
    }),
  );

  it.effect("comes back to a worker on another machine when no chat is left", () =>
    Effect.gen(function* () {
      const chat = yield* startChat("linked-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.archive", chat);
      const { handle, linked } = yield* standIn();
      yield* handle(ended(yield* finishThere(task)));
      assert.lengthOf(linked, 1);
      assert.equal(linked[0]?.environmentId, box);
      assert.equal(linked[0]?.threadId, task.remoteChild?.threadId);
      assert.include(linked[0]?.text, "tell them yourself now: call `send_to_user` with `mention`");
    }),
  );

  it.effect("is tried again while the worker's machine is away", () =>
    Effect.gen(function* () {
      const chat = yield* startChat("away-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.archive", chat);
      let tries = 0;
      const { handle, linked } = yield* standIn([], () =>
        ++tries < 3
          ? Effect.fail(
              new OrchestratorMcpFailure({ code: "orchestration_error", message: "Away." }),
            )
          : Effect.void,
      );
      yield* handle(ended(yield* finishThere(task)));
      assert.equal(tries, 3);
      assert.lengthOf(linked, 1);
    }).pipe(Effect.provideService(ReportStandIn.RetrySchedule, Schedule.forever)),
  );

  it.effect("goes home from the machine that only does the work, else its worker tells", () =>
    Effect.gen(function* () {
      const home = {
        environmentId: EnvironmentId.make("environment:home"),
        threadId: ThreadId.make("thread:at-home"),
        title: "At home",
      };
      const chat = yield* startChat("home-chat", home);
      const task = yield* delegateHere(chat);
      yield* finishHere(task);
      yield* remove("thread.archive", chat);
      const { handle, linked } = yield* standIn();
      yield* handle(ended(yield* taskOf(chat)));
      assert.lengthOf(linked, 1);
      assert.equal(linked[0]?.threadId, home.threadId);
      assert.include(linked[0]?.text, REPORT);
      assert.deepEqual(yield* heardBy(task.childThreadId!), []);

      // The worker's machine often has no link back.
      const second = yield* startChat("unlinked-chat", home);
      const unlinked = yield* delegateHere(second);
      yield* finishHere(unlinked);
      yield* remove("thread.archive", second);
      const refused = yield* standIn([], () =>
        Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message: "No link." })),
      );
      yield* refused.handle(ended(yield* taskOf(second)));
      assert.lengthOf(yield* heardBy(unlinked.childThreadId!), 1);
    }),
  );

  it.effect("still arrives when the user deleted the chat", () =>
    Effect.gen(function* () {
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const captain = yield* startChat("deleted-captain");
      const chat = yield* startChat("deleted-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.delete", chat);
      // Nothing here runs the clean-up that a purge waits for.
      yield* sql`DELETE FROM orchestration_v2_effect_outbox WHERE thread_id = ${chat}`;
      // Of the chat only the task stays, as its worker there goes on and reports to it.
      yield* maintenance.purgeDeletedThread(chat);
      const kept = yield* orchestrator.getThreadProjection(chat);
      assert.lengthOf(kept.subagents, 1);
      assert.deepEqual([kept.messages, kept.runs, kept.turnItems], [[], [], []]);
      const { handle } = yield* standIn([{ coordinatorThreadId: captain, threadIds: [chat] }]);
      yield* handle(ended(yield* finishThere(task)));
      const [message] = yield* heardBy(captain);
      assert.include(message?.text, REPORT);
      assert.include(message?.text, "was archived or deleted before it read the report");

      yield* TestClock.adjust("2 days");
      yield* maintenance.purgeDeletedThread(chat);
      assert.deepEqual((yield* orchestrator.getThreadProjection(chat)).subagents, []);
    }),
  );

  it.effect("arrives after a restart, and only once however often it is looked at", () =>
    Effect.gen(function* () {
      const captain = yield* startChat("restart-captain");
      const later = yield* startChat("restart-later");
      const chat = yield* startChat("restart-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.archive", chat);
      // It ends with nobody there to hand it on, as when the server stops right then.
      const done = yield* finishThere(task);

      const heard = yield* awaitHeard(captain);
      const first = yield* standIn([{ coordinatorThreadId: captain, threadIds: [chat] }]);
      yield* first.start();
      yield* Fiber.join(heard);
      yield* first.handle(ended(done));

      // Another main chat by the next restart does not get it again.
      const second = yield* standIn([{ coordinatorThreadId: later, threadIds: [chat] }]);
      yield* second.handle(ended(done));
      assert.lengthOf(yield* heardBy(captain), 1);
      assert.deepEqual(yield* heardBy(later), []);
      assert.deepEqual([...first.linked, ...second.linked], []);
    }).pipe(Effect.scoped),
  );

  it.effect("is told to the user by its worker once, not again when that turn ends", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const chat = yield* startChat("loop-chat");
      const task = yield* delegateHere(chat);
      yield* finishHere(task);
      yield* remove("thread.archive", chat);
      const { handle } = yield* standIn();
      yield* handle(ended(yield* taskOf(chat)));
      const [message] = yield* heardBy(task.childThreadId!);
      assert.isDefined(message);
      // Its turn is no new task of the chat that is gone, whose report would come back here again.
      assert.lengthOf((yield* orchestrator.getThreadProjection(chat)).subagents, 1);
    }),
  );

  it.effect("comes once when one answer ended two tasks", () =>
    Effect.gen(function* () {
      const chat = yield* startChat("shared-chat");
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const first = yield* delegateThere(chat);
      const run = yield* firstRun(chat);
      yield* orchestrator.dispatch({
        type: "delegated_task.remote.request",
        commandId: CommandId.make("delegate:shared-second"),
        parentThreadId: chat,
        parentRunId: run.id,
        parentNodeId: run.rootNodeId!,
        task: "And this.",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild: first.remoteChild!,
        completionWake: "always",
      });
      const { subagents } = yield* orchestrator.getThreadProjection(chat);
      assert.lengthOf(subagents, 2);
      yield* remove("thread.archive", chat);
      const { handle, linked } = yield* standIn();
      const answer = RunId.make("run:the-one-answer");
      for (const task of subagents) yield* handle(ended(yield* finishThere(task, answer)));
      assert.lengthOf(linked, 1);
      // Longer keys are refused there.
      assert.isBelow(linked[0]!.key.length, 200);
    }),
  );

  it.effect.each(["thread.archive", "thread.delete"] as const)(
    "does not come again with a second task when its chat had read it before %s",
    (type) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const sql = yield* SqlClient.SqlClient;
        const chat = yield* startChat(`read-chat-${type}`);
        const run = yield* firstRun(chat);
        const first = yield* delegateThere(chat);
        yield* orchestrator.dispatch({
          type: "delegated_task.remote.request",
          commandId: CommandId.make(`delegate:read-second-${type}`),
          parentThreadId: chat,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          task: "And this.",
          driver: ProviderDriverKind.make("remote"),
          modelSelection,
          remoteChild: first.remoteChild!,
          completionWake: "always",
        });
        const { subagents } = yield* orchestrator.getThreadProjection(chat);
        const second = subagents.find(({ id }) => id !== first.id)!;
        const answer = RunId.make(`run:read-${type}`);
        yield* finishThere(first, answer);
        yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: CommandId.make(`read:${type}`),
          parentThreadId: chat,
          taskId: first.id,
          observedByRunId: run.id,
        });
        yield* remove(type, chat);
        if (type === "thread.delete") {
          yield* sql`DELETE FROM orchestration_v2_effect_outbox WHERE thread_id = ${chat}`;
          yield* maintenance.purgeDeletedThread(chat);
        }
        const { handle, linked } = yield* standIn();
        yield* handle(ended(yield* finishThere(second, answer)));
        assert.deepEqual(linked, []);
        if (type === "thread.archive") return;
        // With nothing open there any more, nothing of the deleted chat stays.
        yield* maintenance.purgeDeletedThread(chat);
        assert.deepEqual((yield* orchestrator.getThreadProjection(chat)).subagents, []);
      }),
  );

  it.effect("goes to the same one again after a lost answer, whoever could take it by then", () =>
    Effect.gen(function* () {
      const captain = yield* startChat("lost-captain");
      const chat = yield* startChat("lost-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.archive", chat);
      const done = yield* finishThere(task);
      const first = yield* standIn([], () =>
        Effect.fail(
          new OrchestratorMcpFailure({ code: "orchestration_error", message: "No answer." }),
        ),
      );
      yield* first
        .handle(ended(done))
        .pipe(Effect.provideService(ReportStandIn.RetrySchedule, Schedule.recurs(0)));
      const second = yield* standIn([{ coordinatorThreadId: captain, threadIds: [chat] }]);
      yield* second.handle(ended(done));
      assert.deepEqual(yield* heardBy(captain), []);
      assert.lengthOf(second.linked, 1);
    }).pipe(Effect.provideService(ReportStandIn.RetrySchedule, Schedule.recurs(0))),
  );

  it.effect("is not taken for told when nobody could take it", () =>
    Effect.gen(function* () {
      const captain = yield* startChat("refused-captain");
      const chat = yield* startChat("refused-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.archive", chat);
      const done = yield* finishThere(task);
      // Archived there as well.
      const first = yield* standIn([], () =>
        Effect.fail(
          new OrchestratorMcpFailure({ code: "thread_not_sendable", message: "Archived." }),
        ),
      );
      yield* first.handle(ended(done));
      const second = yield* standIn([{ coordinatorThreadId: captain, threadIds: [chat] }]);
      yield* second.handle(ended(done));
      assert.lengthOf(yield* heardBy(captain), 1);
    }),
  );

  it.effect("comes to its own chat when that is back by then", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const chat = yield* startChat("back-chat");
      const task = yield* delegateThere(chat);
      yield* remove("thread.archive", chat);
      yield* orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("unarchive:back-chat"),
        threadId: chat,
      });
      const { handle, linked } = yield* standIn();
      yield* handle(ended(yield* finishThere(task)));
      const [message] = yield* heardBy(chat);
      assert.include(message?.text, "This chat was archived meanwhile");
      assert.deepEqual(linked, []);
    }),
  );

  it.effect("stays dropped when the user stopped the work before the chat went", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const captain = yield* startChat("stopped-captain");
      const chat = yield* startChat("stopped-chat");
      const task = yield* delegateThere(chat);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop:stopped-chat"),
        threadId: chat,
        runId: (yield* firstRun(chat)).id,
      });
      assert.equal((yield* taskOf(chat)).completionDelivery?.state, "disposed");
      yield* remove("thread.archive", chat);
      const { handle, linked } = yield* standIn([
        { coordinatorThreadId: captain, threadIds: [chat] },
      ]);
      yield* handle(ended(yield* finishThere(task)));
      assert.deepEqual(yield* heardBy(captain), []);
      assert.deepEqual(linked, []);
    }),
  );

  it.effect("stays where it is while its chat lives, or was read before the chat went", () =>
    Effect.gen(function* () {
      const captain = yield* startChat("quiet-captain");
      const chat = yield* startChat("quiet-chat");
      const task = yield* delegateThere(chat);
      const { handle } = yield* standIn([{ coordinatorThreadId: captain, threadIds: [chat] }]);
      const done = yield* finishThere(task);
      const disposed: OrchestrationV2Subagent = {
        ...done,
        completionDelivery: { state: "disposed", observedByRunId: null },
      };
      // The user's Stop dropped it.
      yield* handle(ended(disposed));
      yield* remove("thread.archive", chat);
      yield* handle(ended(disposed));
      // Its caller had it, or does not want it.
      const archived = yield* taskOf(chat);
      yield* handle(
        ended({
          ...archived,
          completionDelivery: { state: "delivered", observedByRunId: null },
        }),
      );
      yield* handle(ended({ ...archived, completionWake: undefined }));
      assert.deepEqual(yield* heardBy(captain), []);
    }),
  );
});
