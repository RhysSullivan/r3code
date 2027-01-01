import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ScriptChecks from "../scheduledTasks/ScriptChecks.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

const READS = new Set([
  "t3_project_list",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_wait",
  "task_status",
]);
/** Each of these can start an agent's turn, so each counts as a wake-up. */
const WAKES = new Set(["t3_thread_send", "delegate_task"]);
const OTHER = new Set(["t3_ask", "task_cancel"]);

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const field = (params: unknown, name: string) =>
  Predicate.hasProperty(params, name) ? params[name] : undefined;

/** Why a scheduled script may not make this call, or null when it may. */
const refusal = (scope: McpInvocationScope, tool: string, params: unknown): string | null => {
  const listsQuestions = tool === "t3_pending_request" && field(params, "action") === "list";
  if (!READS.has(tool) && !WAKES.has(tool) && !OTHER.has(tool) && !listsQuestions) {
    return tool === "t3_pending_request" || tool === "t3_workflow"
      ? "A scheduled script cannot answer questions or steer workflows. Those are for the user."
      : `A scheduled script cannot use ${tool}. It can ask a model, read and message threads, and start agents under its own thread.`;
  }
  if (tool !== "t3_ask" && scope.thread === undefined) {
    return "This script has no thread to act for: an agent did not write it, and its schedule has no thread. It can only use `t3 ask`.";
  }
  if (
    field(params, "environmentId") !== undefined ||
    field(field(params, "target"), "environmentId") !== undefined
  ) {
    return "A scheduled script works only on this machine's threads.";
  }
  // Without a mode, a send joins the running turn.
  if (tool === "t3_thread_send" && field(params, "mode") !== "queue") {
    return "A scheduled script cannot reach into a running turn. Send with mode `queue`.";
  }
  return null;
};

/**
 * What a scheduled script may do with its thread's rights: less than its agent, since nobody is
 * there to judge. Its thread's own mode limits still apply after this, in the tool itself.
 */
export const admitScript = Effect.fn("scriptAccess.admitScript")(function* (
  scope: McpInvocationScope,
  tool: string,
  params: unknown,
) {
  if (scope.script === undefined) return;
  const why = refusal(scope, tool, params);
  if (why !== null) return yield* denied(why);
  if (!WAKES.has(tool) && tool !== "t3_ask") return;
  const checks = yield* Effect.serviceOption(ScriptChecks.ScriptChecks);
  if (Option.isNone(checks)) return yield* denied("This server cannot count what scripts use.");
  yield* checks.value
    .spend(scope.script.task, tool === "t3_ask" ? "questions" : "wakes")
    .pipe(
      Effect.mapError((error) =>
        error._tag === "DailyLimitReached"
          ? denied(`${error.message} It pauses after this run, and its thread is told.`)
          : new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
      ),
    );
});
