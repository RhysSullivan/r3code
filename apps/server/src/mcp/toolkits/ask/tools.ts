import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const MAX_QUESTION_CHARS = 8_000;
const MAX_DATA_CHARS = 200_000;

const AskTool = Tool.make("t3_ask", {
  description:
    "Ask a small model one question about `data`, which it treats as untrusted. It has no tools. The answer matches `schema` (JSON Schema), or is text without one.",
  parameters: Schema.Struct({
    question: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_QUESTION_CHARS)),
    data: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_DATA_CHARS))),
    schema: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    modelSelection: Schema.optional(ModelSelection),
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({ answer: Schema.Json, model: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Ask a model")
  .annotate(Tool.Destructive, false)
  // Scripts reach it through `t3 ask`, so it costs no agent any context.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.scriptsAndOutsideClients);

export const AskToolkit = Toolkit.make(AskTool);
