import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import {
  CLAUDE_PROVIDER,
  CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL,
} from "./Adapters/ClaudeAdapterSupport.ts";

const isProtocolError = Schema.is(ProviderAdapter.ProviderAdapterProtocolError);
const isTurnStartError = Schema.is(ProviderAdapter.ProviderAdapterTurnStartError);

/**
 * Claude refuses these before it reads the prompt: replacing a process running background work,
 * launch arguments whose appended system prompt or settings cannot be read, or MCP registration
 * that never answers while the query opens. A query that ends before the turn attaches (such as a
 * rejected resume point) never received the prompt either.
 */
const PROMPT_REFUSAL_TAGS = [
  "ClaudeBackgroundWorkBlocksQueryReplacementError",
  "ClaudeAppendSystemPromptFileError",
  "ClaudeAppendSystemPromptMissingValueError",
  "ClaudeSettingsLaunchArgError",
  "ClaudeMcpRegistrationTimeoutError",
] as const;

export const refusedBeforePrompt = (error: unknown): boolean =>
  PROMPT_REFUSAL_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (isTurnStartError(error) && error.refusedBeforePrompt === true) ||
  (isProtocolError(error) &&
    error.driver === CLAUDE_PROVIDER &&
    error.detail === CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL) ||
  (Predicate.hasProperty(error, "cause") && refusedBeforePrompt(error.cause));

const promptNotTaken = (error: unknown): boolean =>
  (isTurnStartError(error) && error.promptNotTaken === true) ||
  (Predicate.hasProperty(error, "cause") && promptNotTaken(error.cause));

/**
 * Whether the agent can have taken the prompt of a start that failed. Only what is certain counts
 * as not taken: a request nobody answered may have arrived, and sending it again would do its work
 * twice.
 */
export const promptDeliveryOf = (
  error: unknown,
): NonNullable<OrchestrationV2Run["promptDelivery"]> =>
  refusedBeforePrompt(error) || promptNotTaken(error) ? "not_taken" : "unknown";
