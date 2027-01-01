import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type CaptainMove, undoCaptainMove } from "@t3tools/client-runtime/state/captain";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { alert } from "../../ui/uikit.ts";
import { showThreadUndoNotice } from "../home/threadUndoNotice.ts";

/** Makes a thread a captain, or an ordinary thread again. Resolves to whether it did. */
export async function setThreadCaptain(
  { environmentId, threadId }: ScopedThreadRef,
  captain: boolean,
  /** `captainForProject`: the thread is a project's main chat, which Labs does not gate. */
  options: { readonly captainForProject?: boolean } = {},
): Promise<boolean> {
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setCaptain,
    {
      environmentId,
      input: {
        threadId,
        captain,
        ...(captain && options.captainForProject ? { captainForProject: true } : {}),
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") return true;
  if (!isAtomCommandInterrupted(result)) {
    alert(
      captain
        ? m(msg("Could not make this thread a captain"))
        : m(msg("Could not turn this captain back into a thread")),
      errorDisplayMessage(squashAtomCommandFailure(result), m) ??
        m(msg("Check the connection and try again.")),
    );
  }
  return false;
}

/** Moves a thread to a captain, or takes it back from the one that runs it. Both can be undone. */
export async function moveThreadToCaptain(
  { environmentId, threadId }: ScopedThreadRef,
  move: CaptainMove,
): Promise<void> {
  const moves = "to" in move;
  const undo = undoCaptainMove(
    move,
    appAtomRegistry.get(environmentThreadShells.threadShellAtom({ environmentId, threadId })),
  );
  const sequence = ThreadUndo.nextSequence();
  const claim = ThreadUndo.begin("captain", `${environmentId}:${threadId}`);
  const send = async (direction: CaptainMove) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.assignCaptain,
      { environmentId, input: { threadId, move: direction } },
      { reportFailure: false },
    );
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      alert(
        "from" in direction
          ? m(msg("Could not remove the thread from the captain"))
          : m(msg("Could not move the thread to the captain")),
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Check the connection and try again.")),
      );
    }
    return false;
  };
  if (!(await send(move))) {
    claim.finish();
    return;
  }
  showThreadUndoNotice({
    action: moves ? "MovedToCaptain" : "RemovedFromCaptain",
    sequence,
    claim,
    undo: async () => void (await send(undo)),
  });
}
