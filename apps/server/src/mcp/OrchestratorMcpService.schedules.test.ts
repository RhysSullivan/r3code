import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as ScriptChecks from "../scheduledTasks/ScriptChecks.ts";
import { addNews } from "../scheduledTasks/scriptNews.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";

const environment = descriptorOf("schedule-test", "Schedule test");

const layerCore = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-schedules-test-",
  name: "mcp-schedules-test",
  environmentDescriptor: environment,
});

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId: ProjectId.make("project"),
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = Schedules.ScheduledTaskService.of({
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    });
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layerCore)),
);

it.effect("an agent sees when a check and a run last failed, and gets what nobody has read", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const checks = yield* ScriptChecks.ScriptChecks;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE scheduled_tasks SET gate_script = 'check', last_run_status = 'failed',
      last_run_at = '2026-12-29T23:18:00.000Z', last_run_error = ${"refused ".repeat(200)}
      WHERE task_id = ${id}`;
    yield* checks.checked(id, "nothing_new");
    yield* checks.changeNews(id, (news) =>
      addNews(news, {
        foundAt: "2026-12-29T23:18:00.000Z",
        output: "Pay by Friday.",
        untriaged: false,
      }),
    );
    const mcp = yield* Mcp.OrchestratorMcpService;
    const [listed] = (yield* mcp.listScheduledTasks(client, {
      projectId: ProjectId.make("project"),
    })).tasks;
    expect(listed).toMatchObject({
      lastRunAt: "2026-12-29T23:18:00.000Z",
      lastCheckResult: "nothing_new",
    });
    expect(listed?.lastRunError).toHaveLength(1_001);
    const deleted = yield* mcp.deleteScheduledTask(client, { scheduledTaskId: id });
    expect(deleted.unreadNews).toContain("Pay by Friday.");
    expect((yield* schedules.list()).tasks).toEqual([]);
  }).pipe(Effect.provide(Mcp.layer.pipe(Layer.provideMerge(layerCore)))),
);
