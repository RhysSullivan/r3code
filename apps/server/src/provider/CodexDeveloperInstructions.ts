import type { AgentFeedbackMode } from "@t3tools/contracts/settings";
import type { V2AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";

import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

export interface T3CodeToolAvailability {
  readonly browser: boolean;
  readonly device: boolean;
  readonly nativeSubagents?: boolean;
  readonly homeWidgets?: boolean;
  /** Its brief comes with its messages, so it gets none of the general sections. */
  readonly captain?: boolean;
}

const normalizeAvailability = (
  availability: boolean | T3CodeToolAvailability,
): T3CodeToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

const CODEX_BACKGROUND_WAIT_INSTRUCTIONS = `## Waiting for a command

To wait for a command (tests, a build, a watch script), leave it running in its \`exec_command\` session, call \`t3_background_wait\` with \`taskIds: ["<session_id>"]\`, and end your turn. You are woken with the output when it exits. If only the user can end it (sign-in), add \`needsUserAction: true\`. Never use \`&\`, \`nohup\` or \`setsid\` for it: its end cannot wake you. For a command you leave running but do not wait for, such as a dev server, pass \`waiting: false\`: a delegated task's result is held until its other running commands end.`;

/** Instructions for unavailable tools would steer the model away from its remaining automation. */
const toolInstructions = (tools: T3CodeToolAvailability): string =>
  [
    tools.browser ? T3_CODE_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");

export interface CodexRuntimeInfo {
  readonly agentFeedback?: AgentFeedbackMode;
  readonly groupChats?: boolean | undefined;
  readonly model: string;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | T3CodeToolAvailability = true,
): Record<string, V2AdditionalContextEntry> {
  const availability = normalizeAvailability(toolsAvailable);
  const captain = availability.captain === true;
  const tools = captain ? "" : toolInstructions(availability);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...Object.fromEntries(
      (captain
        ? []
        : t3CodeOrchestrationSections(availability.nativeSubagents, {
            themeRouting: true,
            widgetRouting: availability.homeWidgets === true,
          })
      ).map((section, index) => [
        `t3_code_orchestration_${String(index + 1).padStart(2, "0")}`,
        { kind: "application" as const, value: section },
      ]),
    ),
    t3_code_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({
        harness: "Codex",
        ...runtime,
        pullRequestLinking: !captain,
      }),
    },
    ...(tools ? { t3_code_tools: { kind: "application", value: tools } } : {}),
    ...(captain
      ? {}
      : { t3_code_waiting: { kind: "application", value: CODEX_BACKGROUND_WAIT_INSTRUCTIONS } }),
  };
}
