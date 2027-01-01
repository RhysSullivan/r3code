import { withdrawWaitingMessage } from "@t3tools/client-runtime/state/message-send-attempts";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";

import { appAtomRegistry } from "./atom-registry";
import { messageSendAttempt } from "./message-send-attempts";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import { threadEnvironment } from "./threads";
import { workspaceConnections } from "./workspace";

/**
 * Makes sure the server does not run a waiting message that is about to be edited or deleted
 * here. Fails when that cannot be known.
 */
export async function takeBackMessage(message: QueuedThreadMessage): Promise<void> {
  const attempt = messageSendAttempt(message.messageId);
  return withdrawWaitingMessage(
    attempt,
    () =>
      appAtomRegistry
        .get(workspaceConnections.environmentsAtom)
        .some(
          (environment) =>
            environment.environmentId === message.environmentId &&
            environment.connectionState === "connected",
        ),
    async () => {
      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.withdrawMessage, {
        environmentId: message.environmentId,
        input: {
          threadId: message.threadId,
          messageId: message.messageId,
          startsThread: message.creation !== undefined,
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      return result.value;
    },
  );
}
