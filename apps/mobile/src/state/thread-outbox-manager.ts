import { createThreadOutboxManager as createManager } from "@t3tools/client-runtime/state/thread-outbox-manager";
import type { QueuedThreadMessage } from "./thread-outbox-model";
export {
  ThreadOutboxManagerError,
  type ThreadOutboxManagerOptions,
} from "@t3tools/client-runtime/state/thread-outbox-manager";
export const createThreadOutboxManager = createManager<QueuedThreadMessage>;
