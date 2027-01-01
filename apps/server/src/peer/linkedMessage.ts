import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { OrchestrationV2LinkedSender } from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Schema from "effect/Schema";

/** A message that T3 Code itself owes a thread in a linked environment. */
export const LinkedMessage = Schema.Struct({
  /** Names it there: sent again under the same key, it arrives once. */
  key: Schema.String,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  text: Schema.String,
  /** What it may reach there: threads within these modes. */
  limits: Schema.Struct({
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
  }),
  sender: Schema.optionalKey(OrchestrationV2LinkedSender),
  /** Attachments of a thread here that go along. */
  attached: Schema.optionalKey(
    Schema.Struct({ threadId: ThreadId, attachments: Schema.Array(ChatAttachment) }),
  ),
});
export type LinkedMessage = typeof LinkedMessage.Type;

/** No later try changes these: the link ended, or the thread there is gone or out of reach. */
export const isFinalRefusal = ({ code }: Pick<OrchestratorMcpFailure, "code">) =>
  code !== "orchestration_error" && code !== "thread_not_sendable";
