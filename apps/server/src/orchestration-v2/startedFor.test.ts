import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const elsewhere = EnvironmentId.make("environment:elsewhere");
const id = (name: string) => ThreadId.make(`thread:${name}`);

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "started-for" },
    ProviderAdapterRegistry.layerFromAdapters([
      {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
        openSession: () => Effect.die("No provider process needed for where a thread is listed"),
      } as ProviderAdapter.ProviderAdapter["Service"],
    ]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      // Nobody may be woken by where a thread is listed.
      continuationRequests: Layer.succeed(
        ProviderContinuationRequests.ProviderContinuationRequests,
        {
          offer: () => Effect.die("Listing a thread somewhere woke another one"),
          take: Effect.never,
        },
      ),
    },
  ),
);

type Create = Extract<OrchestrationV2Command, { readonly type: "thread.create" }>;
const create = (name: string, fields: Partial<Create> = {}) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "agent",
      creationSource: "mcp",
      commandId: CommandId.make(`create:${name}`),
      threadId: id(name),
      projectId: ProjectId.make("project:started-for"),
      title: name,
      modelSelection: { instanceId, model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      ...fields,
    });
    return yield* shell(name);
  });
const shell = (name: string) =>
  Effect.gen(function* () {
    const found = yield* (yield* Orchestrator.OrchestratorV2).getThreadShell(id(name));
    assert.isNotNull(found);
    return found!;
  });
const chat = (name: string) => create(name, { createdBy: "user", creationSource: "web" });
/** A thread as older work left it, without the command that would have made it so. */
const store = (name: string, fields: Partial<OrchestrationV2AppThread>) =>
  Effect.gen(function* () {
    const thread = yield* (yield* ProjectionStore.ProjectionStoreV2).getThread(id(name));
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make(`store:${name}:${Object.keys(fields).join()}`),
          type: "thread.metadata-updated",
          threadId: thread.id,
          occurredAt: yield* DateTime.now,
          payload: { ...thread, ...fields },
        },
      ],
    });
  });
const worker = (name: string, parent: string) =>
  Effect.gen(function* () {
    yield* create(name);
    yield* store(name, {
      lineage: {
        parentThreadId: id(parent),
        relationshipToParent: "subagent",
        rootThreadId: id(parent),
      },
    });
  });
const assign = (
  name: string,
  fields: Omit<
    Extract<OrchestrationV2Command, { readonly type: "thread.captain.assign" }>,
    "type" | "commandId" | "threadId"
  >,
  key = "",
) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.captain.assign",
      commandId: CommandId.make(`assign:${name}:${key}`),
      threadId: id(name),
      ...fields,
    }),
  );

it.layer(layerTest)("the chat a thread was started for", (it) => {
  it.effect("is the one at the top, however many workers are between", () =>
    Effect.gen(function* () {
      yield* chat("project");
      yield* worker("worker", "project");
      yield* worker("worker-of-worker", "worker");
      const launched = yield* create("launched", { launchedFrom: { threadId: id("project") } });
      assert.deepEqual(launched.startedFor, { threadId: id("project"), title: "project" });
      const nested = yield* create("nested", {
        startedFor: { threadId: id("worker-of-worker") },
      });
      assert.deepEqual(nested.startedFor, launched.startedFor);
      // What a started thread starts belongs to the same chat.
      const next = yield* create("started-by-started", {
        launchedFrom: { threadId: id("nested") },
      });
      assert.deepEqual(next.startedFor, launched.startedFor);
      // Listed there, but nobody runs it: it keeps a lineage of its own.
      assert.isNull(nested.lineage.parentThreadId);

      // The worker is gone; the chat it worked for is not.
      const now = yield* DateTime.now;
      yield* store("worker", { deletedAt: now });
      const late = yield* create("late", { startedFor: { threadId: id("worker") } });
      assert.deepEqual(late.startedFor, launched.startedFor);
    }),
  );

  it.effect("may be on a machine that is off or has never heard of it", () =>
    Effect.gen(function* () {
      const startedFor = { environmentId: elsewhere, threadId: id("unheard-of"), title: "There" };
      const there = yield* create("for-elsewhere", {
        startedFor,
        initialMessage: {
          messageId: MessageId.make("message:for-elsewhere"),
          text: "Go on.",
          attachments: [],
        },
      });
      assert.deepEqual(there.startedFor, startedFor);
      assert.isNotNull(there.latestRunId);
      // A worker here that works for a thread there leads on to it.
      yield* create("task-from-there", {
        linkOrigin: { sessionId: "link", label: "There" },
        delegatedFrom: startedFor,
      });
      assert.isUndefined((yield* shell("task-from-there")).startedFor);
      const byTask = yield* create("by-task", {
        launchedFrom: { threadId: id("task-from-there") },
      });
      assert.deepEqual(byTask.startedFor, startedFor);
    }),
  );

  it.effect("is none for what has a place of its own, or whose chat is gone", () =>
    Effect.gen(function* () {
      yield* chat("owner");
      const launchedFrom = { threadId: id("owner") };
      const own = [
        yield* create("by-user", { createdBy: "user", launchedFrom }),
        yield* create("asked-for", { launchedFrom, startedFor: null }),
        yield* create("nobody", {}),
        yield* create("unknown", { launchedFrom: { threadId: id("never-existed") } }),
        yield* create("group", { launchedFrom, agentGroup: true }),
        yield* create("in-group", { launchedFrom: { threadId: id("group") } }),
      ];
      yield* chat("deleted");
      yield* store("deleted", { deletedAt: yield* DateTime.now });
      own.push(yield* create("after", { launchedFrom: { threadId: id("deleted") } }));
      assert.deepEqual(
        own.map(({ startedFor }) => startedFor),
        own.map(() => undefined),
      );
    }),
  );

  it.effect("is changed and taken back without a run, a message or a new time", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* chat("new-owner");
      const before = yield* create("stray");
      yield* worker("new-worker", "new-owner");
      const listUnder = { threadId: id("new-worker") };
      const nobody = { captainThreadId: null } as const;

      yield* assign("stray", { ...nobody, listUnder }, "under");
      const moved = yield* shell("stray");
      const startedFor = { threadId: id("new-owner"), title: "new-owner" };
      assert.deepEqual(moved, { ...before, startedFor });
      assert.lengthOf((yield* orchestrator.getThreadProjection(id("new-owner"))).messages, 0);

      // Another chat lists it meanwhile, so an old menu does not take it out of that one.
      const stale = { ...nobody, expectedCaptainThreadId: id("stray") };
      assert.isTrue(yield* Effect.isFailure(assign("stray", stale, "stale")));
      // Never under itself, through others neither.
      assert.isTrue(
        yield* Effect.isFailure(
          assign("new-owner", { ...nobody, listUnder: { threadId: id("stray") } }, "loop"),
        ),
      );
      yield* assign("stray", { ...nobody, expectedCaptainThreadId: id("new-owner") }, "out");
      assert.deepEqual(yield* shell("stray"), { ...before, startedFor: null });
      // Nothing lists it now, so there is nothing to take it out of.
      assert.isTrue(yield* Effect.isFailure(assign("stray", nobody, "again")));
      // Or nobody by name, which only ever concerns the lists.
      assert.isTrue(
        yield* Effect.isFailure(assign("new-worker", { ...nobody, listUnder: null }, "alone")),
      );
      yield* assign("stray", { ...nobody, listUnder }, "under-again");
      yield* assign("stray", { ...nobody, listUnder: null }, "alone");
      assert.isNull((yield* shell("stray")).startedFor);
      // A thread another one runs is that one's to give back.
      assert.isTrue(
        yield* Effect.isFailure(assign("new-worker", { ...nobody, listUnder }, "a-worker")),
      );
    }),
  );

  it.effect("keeps such threads out of the counted older ones, and reads them in the index", () =>
    Effect.gen(function* () {
      const store_ = yield* ProjectionStore.ProjectionStoreV2;
      yield* chat("shelf");
      const settledAt = DateTime.makeUnsafe(Date.UTC(2026, 0, 2));
      const settled = { settledOverride: "settled", settledAt } as const;
      for (const name of ["old-own", "old-started"]) {
        yield* create(name, {
          projectId: ProjectId.make("project:shelf"),
          ...(name === "old-started" ? { launchedFrom: { threadId: id("shelf") } } : {}),
        });
        yield* store(name, settled);
      }
      const before = { settledAt: "2026-01-03T00:00:00.000Z" };
      const projectIds = [ProjectId.make("project:shelf")];
      for (const scope of [projectIds, undefined]) {
        const page = yield* store_.listOlderSettledThreads({ before, projectIds: scope, limit: 5 });
        assert.deepEqual(page.threadIds, [id("old-own")]);
      }
      const { counts } = yield* store_.listOlderSettledThreads({ before, projectIds, limit: 0 });
      assert.deepEqual(
        counts.map(({ count }) => count),
        [1],
      );
      const index = yield* store_.listActiveShellIndex();
      const startedFor = (name: string) => index.find((entry) => entry.id === id(name))?.startedFor;
      assert.deepEqual(startedFor("old-started"), { threadId: id("shelf") });
      assert.isUndefined(startedFor("old-own"));
    }),
  );
});
