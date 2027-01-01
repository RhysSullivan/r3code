import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { answerQuestion, scriptQuestionModel } from "../../../scheduledTasks/scriptQuestion.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { AskToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(AskToolkit, {
  t3_ask: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const thread =
          scope.thread === undefined
            ? null
            : yield* threads
                .getThreadShell(scope.thread.threadId)
                .pipe(Effect.orElseSucceed(() => null));
        const modelSelection = yield* scriptQuestionModel({
          asked: input.modelSelection,
          projectId: thread?.projectId ?? input.projectId ?? null,
        });
        const answer = yield* answerQuestion({ ...input, modelSelection });
        return { answer, model: modelSelection.model };
      }).pipe(
        Effect.mapError(
          (error) => new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail }),
        ),
      ),
    { linkedCallers: { refused: "spend this environment's model usage" } },
  ),
});
