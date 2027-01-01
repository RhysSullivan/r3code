import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  presentProviderGoal,
  type ProviderGoalPresentation,
  providerGoalControls,
} from "@t3tools/client-runtime/state/thread-execution";
import type { ProviderGoalCommand } from "@t3tools/client-runtime/state/thread-floating-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { m as mNow, useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { useThreadRunControls } from "../../state/threadRun.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { showAlert } from "../../ui/uikit.ts";

const pendingFamily = Atom.family((_key: string) => Atom.make(false).pipe(Atom.keepAlive));

/** The thread's goal once its conversation shows, with what this connection may do to it. */
export function useThreadGoal(threadRef: ScopedThreadRef): {
  readonly presentation: ProviderGoalPresentation;
  readonly canClear: boolean;
  readonly canResume: boolean;
  readonly disabled: boolean;
} | null {
  const m = useMessages();
  const locale = useFormattingLocale();
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const loaded = useAtomValue(
    environmentThreadDetails.threadOutlineAtom(threadRef),
    (thread) => thread !== null,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(threadRef.environmentId));
  const { busy } = useThreadRunControls(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const pending = useAtomValue(pendingFamily(scopedThreadKey(threadRef)));
  const goal = shell?.goal ?? null;
  if (shell === null || goal === null || !loaded) return null;
  return {
    presentation: presentProviderGoal(goal, busy, m, locale),
    ...providerGoalControls({
      goal,
      driver: providers?.find((entry) => entry.instanceId === shell.modelSelection.instanceId)
        ?.driver,
      busy,
    }),
    disabled: !canOperate || pending,
  };
}

/** Sends the command as the thread's own message, not with the picks waiting in its composer. */
export async function runGoalCommand(
  threadRef: ScopedThreadRef,
  command: ProviderGoalCommand,
): Promise<void> {
  const pending = pendingFamily(scopedThreadKey(threadRef));
  const thread = appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef));
  if (thread === null || appAtomRegistry.get(pending)) return;
  appAtomRegistry.set(pending, true);
  const { runtimeMode, interactionMode } = thread.projection.thread;
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: {
          messageId: MessageId.make(randomUUID()),
          role: "user",
          text: command,
          attachments: [],
        },
        runtimeMode,
        interactionMode,
        dispatchMode: "start",
      },
    },
    { reportFailure: false },
  );
  appAtomRegistry.set(pending, false);
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    void showAlert(
      mNow(msg("Could not update goal")),
      errorDisplayMessage(squashAtomCommandFailure(result), mNow) ?? mNow(msg("Try again.")),
    );
  }
}
