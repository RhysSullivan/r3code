import { type M, msg } from "gt-i18n";
import { directFileAttachmentUploadBytes, fileAttachmentTooLargeMessage } from "./attachments.ts";
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import {
  ModelSelection,
  type ModelSelection as ModelSelectionType,
} from "@t3tools/contracts/modelSelection";
import { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  ProviderInteractionMode,
  RuntimeMode,
  type ProviderInteractionMode as ProviderInteractionModeType,
  type RuntimeMode as RuntimeModeType,
} from "@t3tools/contracts/providerPolicy";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import {
  shouldRetryThreadOutboxDelivery,
  type ThreadOutboxDeliveryAction,
} from "./threadOutbox.ts";
import * as Schema from "effect/Schema";
import { normalizeQueuedCodexEffort } from "@t3tools/shared/model";

export {
  resolveThreadOutboxDeliveryAction,
  shouldRetryThreadOutboxDelivery,
  type ThreadOutboxDeliveryAction,
} from "./threadOutbox.ts";

import { DraftComposerAttachmentSchema } from "./queuedAttachments.ts";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { withImplicitFastModeDefault } from "@t3tools/shared/model";

import { scopedThreadKey } from "../environment/scoped.ts";
import { replyDraftKey } from "./replyDraftKey.ts";

// v4 file-backed writes require native baselines with embedded readers and storage guards.
const THREAD_OUTBOX_SCHEMA_VERSION = 4;

const QueuedThreadCreationSchema = Schema.Struct({
  projectId: ProjectId,
  projectTitle: Schema.optional(Schema.String),
  projectCwd: Schema.optional(Schema.String),
  workspaceMode: Schema.Literals(["local", "worktree"]),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  startFromOrigin: Schema.optional(Schema.Boolean),
  pullRequestReference: Schema.optional(Schema.String),
  repositories: Schema.optional(Schema.Array(Schema.String)),
  startsFromRepositoryDefaults: Schema.optional(Schema.Boolean),
  captain: Schema.optional(Schema.Boolean),
  captainForProject: Schema.optional(Schema.Boolean),
  group: Schema.optional(ThreadGroup),
});

export const QueuedThreadMessageSchema = Schema.Struct({
  schemaVersion: Schema.Literals([1, 2, 3, THREAD_OUTBOX_SCHEMA_VERSION]),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  commandId: CommandId,
  text: Schema.String,
  restoreToDraft: Schema.optional(Schema.Boolean),
  answers: Schema.optional(MessageId),
  context: Schema.optional(OrchestrationMessageContext),
  attachments: Schema.Array(DraftComposerAttachmentSchema),
  modelSelection: Schema.optional(ModelSelection),
  dispatchMode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
  compactBeforeSend: Schema.optional(Schema.Boolean),
  freshContext: Schema.optional(Schema.Boolean),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  creation: Schema.optional(QueuedThreadCreationSchema),
  sourceDraftKey: Schema.optional(Schema.String),
  createdAt: IsoDateTime,
});

const decodeStoredQueuedThreadMessage = Schema.decodeUnknownSync(QueuedThreadMessageSchema);
const encodeStoredQueuedThreadMessage = Schema.encodeUnknownSync(QueuedThreadMessageSchema);

export type QueuedThreadCreation = typeof QueuedThreadCreationSchema.Type;
export type QueuedThreadMessage = Omit<typeof QueuedThreadMessageSchema.Type, "schemaVersion">;
export type QueueEntry = Pick<
  QueuedThreadMessage,
  "environmentId" | "threadId" | "messageId" | "createdAt"
>;
export interface ThreadSettingsSnapshot {
  readonly modelSelection: ModelSelectionType;
  readonly runtimeMode: RuntimeModeType;
  readonly interactionMode: ProviderInteractionModeType;
}

// Providers without a Build/Plan toggle always run in build mode.
function resolveProviderInteractionMode(
  provider: Pick<ServerProvider, "showInteractionModeToggle"> | undefined,
  interactionMode: ProviderInteractionModeType,
): ProviderInteractionModeType {
  return provider?.showInteractionModeToggle === false
    ? DEFAULT_PROVIDER_INTERACTION_MODE
    : interactionMode;
}

export function resolveQueuedThreadSettings(
  message: Pick<QueuedThreadMessage, "modelSelection" | "runtimeMode" | "interactionMode">,
  thread: ThreadSettingsSnapshot,
  providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "showInteractionModeToggle"> & {
      readonly driver?: ServerProvider["driver"];
      readonly models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "capabilities">>;
    }
  > = [],
): ThreadSettingsSnapshot {
  const selection = message.modelSelection ?? thread.modelSelection;
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return {
    modelSelection:
      provider?.driver === "codex"
        ? normalizeQueuedCodexEffort(
            selection,
            provider.models.find((model) => model.slug === selection.model)?.capabilities,
          )
        : withImplicitFastModeSelection(selection, providers),
    runtimeMode: message.runtimeMode ?? thread.runtimeMode,
    interactionMode: resolveProviderInteractionMode(
      provider,
      message.interactionMode ?? thread.interactionMode,
    ),
  };
}

export function encodeQueuedThreadMessage(message: QueuedThreadMessage): unknown {
  return encodeStoredQueuedThreadMessage({
    schemaVersion: THREAD_OUTBOX_SCHEMA_VERSION,
    ...message,
  });
}

export function decodeQueuedThreadMessage(value: unknown): QueuedThreadMessage {
  const { schemaVersion: _, ...message } = decodeStoredQueuedThreadMessage(value);
  return message;
}

/** The draft of its chat that a message was written in. */
export function draftKeyOfQueuedMessage(
  message: Pick<QueuedThreadMessage, "environmentId" | "threadId" | "answers">,
): string {
  const threadKey = scopedThreadKey(message);
  return message.answers === undefined ? threadKey : replyDraftKey(threadKey, message.answers);
}

export function groupQueuedThreadMessages<Entry extends QueueEntry>(
  messages: ReadonlyArray<Entry>,
): Record<string, ReadonlyArray<Entry>> {
  const deduplicated = new Map<MessageId, Entry>();
  for (const message of messages) {
    deduplicated.set(message.messageId, message);
  }

  const grouped: Record<string, Array<Entry>> = {};
  for (const message of deduplicated.values()) {
    const threadKey = scopedThreadKey(message);
    (grouped[threadKey] ??= []).push(message);
  }
  for (const queue of Object.values(grouped)) {
    queue.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }
  return grouped;
}

export function flattenQueuedThreadMessages<Entry extends QueueEntry>(
  queues: Record<string, ReadonlyArray<Entry>>,
): ReadonlyArray<Entry> {
  return Object.values(queues).flat();
}

export type ThreadOutboxDispatchStep =
  | { readonly step: "wait" }
  | { readonly step: "remove" }
  | { readonly step: "retry" }
  | { readonly step: "restore"; readonly reason: (m: M) => string }
  | { readonly step: "send" };

export function resolveThreadOutboxDispatchStep(input: {
  readonly deliveryAction: ThreadOutboxDeliveryAction;
  readonly fileAttachments: ReadonlyArray<{ readonly name: string; readonly sizeBytes: number }>;
  readonly serverConfig: {
    readonly maxFileUploadBytes: number | undefined;
    readonly directRoute?: boolean;
  } | null;
}): ThreadOutboxDispatchStep {
  if (input.deliveryAction !== "send") {
    return { step: input.deliveryAction };
  }
  if (input.serverConfig === null) {
    return { step: "retry" };
  }
  if (input.fileAttachments.length === 0) {
    return { step: "send" };
  }
  const maxBytes = input.serverConfig.maxFileUploadBytes;
  if (maxBytes === undefined) {
    return {
      step: "restore",
      reason: (m) => m(msg("This server does not support file attachments.")),
    };
  }
  const effectiveMaxBytes = directFileAttachmentUploadBytes(
    maxBytes,
    input.serverConfig.directRoute === true,
  );
  const oversized = input.fileAttachments.find(
    (attachment) => attachment.sizeBytes > effectiveMaxBytes,
  );
  return oversized
    ? {
        step: "restore",
        reason: (m) => fileAttachmentTooLargeMessage(oversized.name, effectiveMaxBytes, m),
      }
    : { step: "send" };
}

export function isQueuedThreadCreationSendable(message: QueuedThreadMessage): boolean {
  if (!message.creation) {
    return false;
  }
  const hasContent = message.text.trim().length > 0 || message.attachments.length > 0;
  if (!hasContent || message.modelSelection === undefined) {
    return false;
  }
  return (
    message.creation.workspaceMode !== "worktree" ||
    Boolean(message.creation.branch) ||
    message.creation.startsFromRepositoryDefaults === true
  );
}

export type ThreadOutboxCommandStage = "settings-sync" | "start-turn";
export type ThreadOutboxFailureAction = "retry" | "restore";

export function resolveThreadOutboxFailureAction(input: {
  readonly stage: ThreadOutboxCommandStage;
  readonly error: unknown;
  readonly interrupted: boolean;
}): ThreadOutboxFailureAction {
  // A rejected command ID is answered from its stored receipt, so only transport failures can heal.
  return input.interrupted || shouldRetryThreadOutboxDelivery(input.error) ? "retry" : "restore";
}

export type AcknowledgedThreadMessage = QueuedThreadMessage & {
  /** The server sequence that committed the message; older servers do not report it. */
  readonly sequence?: number;
};
/** Spells out the Fast off the picker shows, or a provider such as Cursor applies its own default. */
export function withImplicitFastModeSelection(
  selection: ModelSelection,
  providers: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "capabilities">>;
  }>,
): ModelSelection {
  const capabilities = providers
    .find((provider) => provider.instanceId === selection.instanceId)
    ?.models.find((model) => model.slug === selection.model)?.capabilities;
  const options = capabilities
    ? withImplicitFastModeDefault(capabilities, selection.options)
    : selection.options;
  return options === undefined || options === selection.options
    ? selection
    : { ...selection, options };
}
