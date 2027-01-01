import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeRun,
  makeThread,
  makeTurnItem,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { applyCaptainChange } from "./responsibilities.ts";
import * as StaleEntryCheck from "./StaleEntryCheck.ts";
import * as TopicProjectCoordinator from "./TopicProjectCoordinator.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
/** What the small model that reads stalls answers, and what it was asked. */
const staleModel = { asked: new Array<string>(), verdict: "waits" };

const layer = Layer.merge(TopicProjectCoordinator.layer, StaleEntryCheck.layer).pipe(
  Layer.provideMerge(TopicProjectStore.layer),
  Layer.provide(
    Layer.succeed(TextGenerators.TextGenerators, {
      runner: () =>
        Effect.succeed((request) => {
          staleModel.asked.push(request.prompt);
          return TextGenerationOperations.decodeJsonReply(
            request,
            "test",
            JSON.stringify({
              items: [{ item: 1, why: "Nobody is on it.", verdict: staleModel.verdict }],
            }),
          );
        }),
      listModels: () => Effect.die("Unexpected model search"),
    }),
  ),
  Layer.provideMerge(McpToolkitSupport.layerMcpToolkitSupport),
  Layer.provideMerge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      prefix: "t3-stale-entries-",
      adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
        McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId: modelSelection.instanceId,
          driver: ProviderDriverKind.make("codex"),
          model: modelSelection.model,
          cwd: process.cwd(),
          capabilities: CodexProviderCapabilities,
          turns: [],
        }),
      ]),
    }),
  ),
  Layer.provide(Layer.merge(NodeServices.layer, FetchHttpClient.layer)),
);

it.effect(
  "tells a captain once of work left lying in its list, and stays quiet about the rest",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projects = yield* ProjectService.ProjectService;
      const store = yield* TopicProjectStore.TopicProjectStore;
      const staleCheck = Effect.flatMap(StaleEntryCheck.StaleEntryCheck, ({ check }) => check());
      staleModel.verdict = "waits";
      yield* projects.create({
        commandId: CommandId.make("create-workspace"),
        projectId: ProjectId.make("workspace"),
        title: "workspace",
        workspaceRoot: process.cwd(),
      });
      const created = yield* Effect.flatMap(
        TopicProjectCoordinator.TopicProjectCoordinator,
        (coordinator) =>
          coordinator.start({
            startCoordinator: true,
            modelSelection,
            name: "Website",
            requestId: "website",
          }),
      );
      const threadId = ThreadId.make(created.coordinatorThreadId!);
      const change = Effect.fnUntraced(function* (note: string) {
        const at = DateTime.formatIso(yield* DateTime.now);
        const { entries } = yield* store.responsibilities("website");
        const fields = { note, status: "in_progress" as const, sources: [], handlers: [] };
        yield* store.changeResponsibilities("website", (state) =>
          Effect.succeed([
            Result.getOrThrow(
              applyCaptainChange(
                state,
                entries.length === 0
                  ? { add: [{ title: "Bird house", ...fields }] }
                  : { update: [{ id: "r1", ...fields }] },
                at,
              ),
            ).state,
            undefined,
          ] as const),
        );
      });
      const told = Effect.map(orchestrator.getThreadProjection(threadId), ({ messages }) =>
        messages.filter(({ text }) => text.includes("seems left lying")),
      );

      yield* change("Being sawn.");
      yield* staleCheck;
      expect(staleModel.asked).toEqual([]);

      // Quiet for long enough, but the model sees that it waits for something. It is asked once.
      yield* change("Ships with the beta.");
      yield* TestClock.adjust("40 minutes");
      yield* staleCheck;
      yield* staleCheck;
      expect(staleModel.asked).toHaveLength(1);
      expect(staleModel.asked[0]).toContain("Ships with the beta.");
      expect(yield* told).toEqual([]);

      staleModel.verdict = "left";
      yield* change("Being painted.");
      yield* TestClock.adjust("40 minutes");
      yield* staleCheck;
      yield* staleCheck;
      expect(yield* told).toMatchObject([
        {
          createdBy: "agent",
          text: expect.stringMatching(/- r1 "Bird house" says in progress.*"Nobody is on it\."/u),
        },
      ]);
      expect(staleModel.asked).toHaveLength(2);
      expect((yield* store.responsibilities("website")).staleTold).toEqual(["r1"]);

      // Once it is put right it is forgotten, so a later stall is news again.
      yield* store.changeResponsibilities("website", (state) =>
        Effect.succeed([
          Result.getOrThrow(
            applyCaptainChange(
              state,
              { update: [{ id: "r1", status: "not_started", sources: [], handlers: [] }] },
              "2026-12-29T00:00:00.000Z",
            ),
          ).state,
          undefined,
        ] as const),
      );
      yield* staleCheck;
      expect((yield* store.responsibilities("website")).staleTold).toBeUndefined();

      // Reports to other workers, which a captain only knows once it opens the thread.
      const eventSink = yield* EventSink.EventSinkV2;
      const worker = ThreadId.make("worker");
      const stranger = ThreadId.make("stranger");
      const run = makeRun(threadId, RunId.make("reading"), yield* DateTime.now, {
        ordinal: 9,
        status: "running",
      });
      const reports = Effect.fnUntraced(function* (name: string, result: string) {
        yield* TestClock.adjust("1 minute");
        const at = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            runEvent(
              `${name}:run`,
              "run.created",
              makeRun(worker, RunId.make(name), at, { ordinal: Number(name.at(-1)) }),
            ),
            {
              id: EventId.make(`${name}:task`),
              type: "subagent.updated",
              threadId,
              nodeId: NodeId.make(name),
              occurredAt: at,
              payload: {
                id: NodeId.make(name),
                threadId,
                runId: null,
                parentNodeId: NodeId.make(name),
                origin: "app_owned",
                createdBy: "agent",
                driver: ProviderDriverKind.make("codex"),
                providerInstanceId: modelSelection.instanceId,
                providerThreadId: null,
                childThreadId: worker,
                nativeTaskRef: null,
                prompt: `Another worker asked for ${name}.`,
                title: "Worker",
                model: null,
                completionWake: "always",
                completionDelivery: { state: "disposed", observedByRunId: null },
                status: "completed",
                result,
                startedAt: at,
                completedAt: at,
                updatedAt: at,
              },
            },
          ],
        });
      });
      yield* eventSink.write({
        events: [
          threadCreatedEvent("worker", makeThread(worker, yield* DateTime.now)),
          threadCreatedEvent("stranger", makeThread(stranger, yield* DateTime.now)),
          runEvent("reading", "run.created", run),
        ],
      });
      yield* store.changeResponsibilities("website", (state) =>
        Effect.succeed([
          Result.getOrThrow(
            applyCaptainChange(
              state,
              {
                add: [
                  {
                    title: "Watch the site",
                    kind: "ongoing",
                    status: "in_progress",
                    handlers: [{ type: "thread", threadId: worker, title: "Worker" }],
                    sources: [],
                  },
                ],
              },
              "2026-12-29T00:00:00.000Z",
            ),
          ).state,
          undefined,
        ] as const),
      );
      staleModel.asked = [];
      yield* reports("report-1", "The certificate runs out on Friday.");
      yield* TestClock.adjust("1 minute");
      const readAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          turnItemUpdatedEvent(
            "read",
            makeTurnItem(threadId, TurnItemId.make("read"), readAt, {
              type: "dynamic_tool",
              toolName: "mcp__t3-code__t3_thread_read",
              input: { threadId: worker },
              output: {},
              runId: run.id,
              ordinal: 9_000_001,
            }),
          ),
        ],
      });
      yield* TestClock.adjust("40 minutes");
      yield* staleCheck;
      expect(staleModel.asked).toEqual([]);

      // The worker looks again by itself, which only its own schedule says.
      const schedules = yield* ScheduledTaskService.ScheduledTaskService;
      for (const [title, wakes] of [
        ["Look at the disk", worker],
        ["Water the plants", stranger],
      ] as const) {
        yield* schedules.upsert({
          title,
          prompt: "Look again.",
          projectId: ProjectId.make(`project:${wakes}`),
          threadId: wakes,
          schedule: { type: "interval", everyMs: 86_400_000 },
          enabled: true,
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
      }
      yield* reports("report-2", "The backup needs a new disk.");
      yield* reports("report-3", "Noted.");
      yield* TestClock.adjust("40 minutes");
      yield* staleCheck;
      expect(staleModel.asked).toHaveLength(1);
      expect(staleModel.asked[0]).toContain("The backup needs a new disk.");
      expect(staleModel.asked[0]).toContain("Another worker asked for report-3.");
      expect(staleModel.asked[0]).toMatch(/"Look at the disk", next .*"Thread worker"/u);
      expect(staleModel.asked[0]).not.toContain("Water the plants");
      expect((yield* told).at(-1)?.text).toContain('thread "Thread worker" (`worker`) reported');
    }).pipe(Effect.provide(layer)),
);
