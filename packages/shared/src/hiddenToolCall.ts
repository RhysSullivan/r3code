import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Predicate from "effect/Predicate";

import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";
import { compactDynamicToolOutput } from "./toolOutput.ts";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

/** Their calls carry secrets, or a question another thread asked the user and its answer. */
const HIDDEN_TOOLS: ReadonlySet<string | null> = new Set(["request_secret", "t3_pending_request"]);

export const isHiddenToolCall = (toolName: string | null): boolean =>
  HIDDEN_TOOLS.has(resolveT3McpToolId(toolName));

/** A call that carries a secret or an approval, down to the fact that it happened. */
export function withoutHiddenToolCall(item: ToolItem): ToolItem {
  if (!isHiddenToolCall(item.toolName)) return item;
  const { output, ...call } = item;
  const action = Predicate.isObject(item.input) ? item.input.action : undefined;
  return {
    ...call,
    input: typeof action === "string" ? { action } : {},
    ...(compactDynamicToolOutput(output, item.toolName)?.isError === true
      ? { output: { isError: true } }
      : {}),
  };
}
