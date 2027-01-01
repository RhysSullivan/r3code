import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { scriptCommandRefusal } from "../cli/scriptCommands.ts";
import * as ServerConfig from "../config.ts";
import * as ScriptChecks from "../scheduledTasks/ScriptChecks.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { admitScript } from "./scriptAccess.ts";

const author = {
  threadId: ThreadId.make("thread-author"),
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
};
const task: ScriptChecks.ScriptRun["task"] = {
  id: ScheduledTaskId.make("task"),
  title: "Watch",
  schedule: { type: "interval", everyMs: 60_000, dailyLimits: { wakes: 2 } },
};
const scope = (from: typeof author | null): McpInvocationScope => ({
  environmentId: EnvironmentId.make("here"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "run",
  thread: from === null ? undefined : { ...from, providerSessionId: "run" },
  client: undefined,
  script: {
    runId: "run",
    author: from,
    task,
  },
});

const layer = ScriptChecks.layer.pipe(
  Layer.provide(ServerConfig.layerTest("/repo", { prefix: "t3-script-access-" })),
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const attempt = (tool: string, params: unknown, from: typeof author | null = author) =>
  admitScript(scope(from), tool, params).pipe(
    Effect.match({ onSuccess: () => "allowed", onFailure: (error) => error.code }),
  );
const spent = Effect.gen(function* () {
  const checks = yield* ScriptChecks.ScriptChecks;
  const { wakesToday, questionsToday } = yield* checks.use(task);
  return { wakesToday, questionsToday };
});

describe("what a scheduled script may call", () => {
  it.effect("keeps back what is the user's, the owner's, or on another machine", () =>
    Effect.gen(function* () {
      const refused: ReadonlyArray<readonly [string, unknown]> = [
        ["t3_pending_request", { action: "respond", threadId: "t", requestId: "r", answers: {} }],
        ["t3_workflow", { action: "signal", runId: "r", wait: "ship", value: { choice: "Ship" } }],
        ["schedule_task", { scheduledTaskId: "task", enabled: true }],
        ["t3_thread_configure", { threadId: "t" }],
        ["t3_captain_thread", { action: "take_over", threadId: "t" }],
        ["pull_request_merge", {}],
        ["t3_thread_send", { threadId: "t", message: "stop", mode: "restart" }],
        ["t3_thread_send", { threadId: "t", message: "now" }],
        [
          "t3_thread_send",
          { threadId: "t", message: "hi", mode: "queue", environmentId: "elsewhere" },
        ],
        ["delegate_task", { task: "go", target: { environmentId: "elsewhere" } }],
      ];
      for (const [tool, params] of refused) {
        expect(yield* attempt(tool, params), tool).toBe("capability_denied");
      }
      expect(
        yield* attempt("t3_thread_send", { threadId: "t", message: "hi", mode: "queue" }, null),
      ).toBe("capability_denied");
      expect(yield* spent).toEqual({ wakesToday: 0, questionsToday: 0 });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("counts every call that can start an agent or a model, up to the day's limit", () =>
    Effect.gen(function* () {
      yield* attempt("t3_thread_read", { threadId: "t" });
      yield* attempt("t3_thread_send", { threadId: "t", message: "hi", mode: "queue" });
      yield* attempt("delegate_task", { task: "go" });
      yield* attempt("t3_ask", { question: "?" }, null);
      expect(yield* spent).toEqual({ wakesToday: 2, questionsToday: 1 });
      expect(yield* attempt("delegate_task", { task: "go" })).toBe("capability_denied");
      expect(yield* spent).toEqual({ wakesToday: 2, questionsToday: 1 });
    }).pipe(Effect.provide(layer)),
  );

  it("runs no command that acts as the machine's owner", () => {
    const env = { T3CODE_SCRIPT_TOKEN: "token" };
    expect(scriptCommandRefusal(["auth", "session", "issue"], env)).toContain("t3 auth");
    expect(scriptCommandRefusal([], env)).toBeDefined();
    expect(scriptCommandRefusal(["ask", "?"], env)).toBeUndefined();
    expect(scriptCommandRefusal(["usage", "limits"], env)).toBeUndefined();
    expect(scriptCommandRefusal(["usage", "cost"], env)).toBeDefined();
    expect(scriptCommandRefusal(["usage", "limits", "--base-dir", "/x"], env)).toBeDefined();
    expect(scriptCommandRefusal(["auth"], {})).toBeUndefined();
  });
});
