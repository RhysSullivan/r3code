import {
  flattenQueuedThreadMessages as flatten,
  type QueuedThreadMessage,
} from "@t3tools/client-runtime/state/thread-outbox-model";
export const flattenQueuedThreadMessages = flatten<QueuedThreadMessage>;
export {
  QueuedThreadMessageSchema,
  type QueuedThreadCreation,
  type QueuedThreadMessage,
  type ThreadSettingsSnapshot,
  resolveQueuedThreadSettings,
  encodeQueuedThreadMessage,
  decodeQueuedThreadMessage,
  draftKeyOfQueuedMessage,
  groupQueuedThreadMessages,
  type ThreadOutboxDispatchStep,
  resolveThreadOutboxDispatchStep,
  isQueuedThreadCreationSendable,
  type ThreadOutboxCommandStage,
  type ThreadOutboxFailureAction,
  resolveThreadOutboxFailureAction,
  type AcknowledgedThreadMessage,
} from "@t3tools/client-runtime/state/thread-outbox-model";
export {
  resolveThreadOutboxDeliveryAction,
  shouldRetryThreadOutboxDelivery,
  threadOutboxRetryDelayMs,
  type ThreadOutboxDeliveryAction,
} from "@t3tools/client-runtime/state/thread-outbox";
