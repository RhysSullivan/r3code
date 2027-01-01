import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ForceStopThreadResult } from "@t3tools/contracts/orchestrationV2";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { ProviderGoalPresentation, RunStopPresentation } from "./threadExecution.ts";
import { childThreadInputsTitle } from "./threadShell.ts";
import type { EnvironmentThreadShell } from "./models.ts";

export interface FloatingStatusAction {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}

export type FloatingWorkingStatus =
  | {
      readonly kind: "child-input";
      readonly label: string;
      readonly accessibilityLabel: string;
      readonly onPress: () => void;
    }
  | {
      readonly kind: "stop";
      readonly label: string;
      readonly unresponsive: boolean;
      readonly action: FloatingStatusAction | null;
    }
  | {
      readonly kind: "goal";
      readonly label: string;
      readonly usage: string | null;
      readonly objective: string;
      readonly accessibilityLabel: string;
      readonly onPress: () => void;
      readonly actions: ReadonlyArray<FloatingStatusAction>;
    }
  | { readonly kind: "extension"; readonly label: string; readonly onPress: () => void }
  | { readonly kind: "preparing"; readonly label: string }
  | {
      readonly kind: "connection";
      readonly label: string;
      readonly onPress: () => void;
    };

/** A connection still retrying on its own; short enough for the thread header subtitle. */
export function connectionRetryLabel(
  input: {
    readonly connectionError: string | null;
    readonly connectionState: EnvironmentConnectionPhase;
    readonly connectionAwaitingApproval?: boolean;
  },
  resolve: M = mSource,
): string | null {
  if (input.connectionState === "reconnecting" && input.connectionAwaitingApproval) {
    return resolve(msg("Awaiting device approval"));
  }
  if (input.connectionState !== "connecting" && input.connectionState !== "reconnecting") {
    return null;
  }
  return input.connectionError === null
    ? resolve(msg("Reconnecting…"))
    : resolve(msg("Retrying connection…"));
}

export function connectionFloatingStatus(
  input: {
    readonly connectionError: string | null;
    readonly connectionState: EnvironmentConnectionPhase;
    readonly environmentLabel: string | null;
    readonly onReconnect: () => void;
  },
  resolve: M = mSource,
): FloatingWorkingStatus | null {
  const environmentLabel = input.environmentLabel ?? resolve(msg("Environment"));
  const unavailable = (label: string): FloatingWorkingStatus => ({
    kind: "connection",
    label,
    onPress: input.onReconnect,
  });

  switch (input.connectionState) {
    case "offline":
      return unavailable(resolve(msg("You are offline")));
    case "unsupported":
      return unavailable(resolve(msg("Client not supported")));
    case "error":
      return unavailable(
        input.connectionError
          ? resolve(
              msg`Failed to connect to ${{ environmentLabel }}: ${{ connectionError: input.connectionError }}`,
            )
          : resolve(msg`Failed to connect to ${{ environmentLabel }}`),
      );
    case "available":
      return unavailable(resolve(msg`${{ environmentLabel }} is not connected`));
    case "connecting":
    case "reconnecting":
    case "connected":
      return null;
  }
}

/** The one status beside the composer, most urgent first. The app draws it and runs its presses. */
export function threadFloatingStatus<
  Child extends Pick<
    EnvironmentThreadShell,
    "environmentId" | "hasPendingApprovals" | "lineage" | "title"
  > & { readonly id: ThreadId },
>(
  input: {
    readonly connection: FloatingWorkingStatus | null;
    /** The conversation shows; the thread's own states wait for it. */
    readonly ready: boolean;
    readonly runStop: Pick<RunStopPresentation, "state"> | null;
    /** Null while this connection cannot force-stop. */
    readonly forceStop: { readonly pending: boolean; readonly onPress: () => void } | null;
    /** An approval or question of this thread is open above the composer. */
    readonly requestOpen: boolean;
    readonly creation: "preparing" | "preparing-worktree" | "failed" | null;
    /** Threads of this one that ask. A captain's chat has a line for each, so it passes none. */
    readonly childInputs: ReadonlyArray<Child>;
    readonly onOpenChild: (child: Child) => void;
    readonly goal: {
      readonly presentation: ProviderGoalPresentation;
      readonly canClear: boolean;
      readonly canResume: boolean;
      readonly disabled: boolean;
      readonly onOpen: () => void;
      readonly onCommand: (command: ProviderGoalCommand) => void;
    } | null;
    readonly extension: ExtensionStatus | null;
  },
  resolve: M = mSource,
): FloatingWorkingStatus | null {
  if (input.connection !== null) return input.connection;
  // Before the request check: an agent stuck on an approval may also ignore Stop.
  if (input.runStop !== null && input.ready) {
    const unresponsive = input.runStop.state === "unresponsive";
    return {
      kind: "stop",
      unresponsive,
      label: unresponsive ? resolve(msg("Not responding to Stop")) : resolve(msg("Stopping…")),
      action:
        unresponsive && input.forceStop !== null
          ? {
              label: input.forceStop.pending
                ? resolve(msg("Force stopping..."))
                : resolve(msg("Force stop")),
              accessibilityLabel: resolve(msg("Force stop the agent")),
              disabled: input.forceStop.pending,
              onPress: input.forceStop.onPress,
            }
          : null,
    };
  }
  if (input.requestOpen) return null;
  if (input.creation === "preparing") {
    return { kind: "preparing", label: resolve(msg("Starting…")) };
  }
  // The conversation shows worktree setup and a failed start in place.
  if (input.creation !== null) return null;
  const child = input.childInputs[0];
  if (child && input.ready) {
    return {
      kind: "child-input",
      label: childThreadInputsTitle(input.childInputs, resolve),
      accessibilityLabel: child.hasPendingApprovals
        ? resolve(msg`Open approval from ${{ title: child.title }}`)
        : resolve(msg`Open question from ${{ title: child.title }}`),
      onPress: () => input.onOpenChild(child),
    };
  }
  const { goal } = input;
  if (goal !== null) {
    const { title, usage, objective } = goal.presentation;
    const action = (
      label: string,
      accessibilityLabel: string,
      command: ProviderGoalCommand,
    ): FloatingStatusAction => ({
      label: resolve(label),
      accessibilityLabel: resolve(accessibilityLabel),
      disabled: goal.disabled,
      onPress: () => goal.onCommand(command),
    });
    return {
      kind: "goal",
      label: title,
      usage,
      objective,
      accessibilityLabel:
        usage === null ? `${title}: ${objective}` : `${title}, ${usage}: ${objective}`,
      onPress: goal.onOpen,
      actions: [
        ...(goal.canResume ? [action(msg("Resume"), msg("Resume goal"), "/goal resume")] : []),
        ...(goal.canClear ? [action(msg("Clear"), msg("Clear goal"), "/goal clear")] : []),
      ],
    };
  }
  return input.extension !== null && input.ready ? { kind: "extension", ...input.extension } : null;
}

export type ProviderGoalCommand = "/goal resume" | "/goal clear";

export interface ExtensionStatus {
  readonly label: string;
  readonly onPress: () => void;
}

/** What Pi's extensions report, on one line and in full. */
export function extensionStatusText(
  statuses: ReadonlyArray<{ readonly text: string }>,
): { readonly label: string; readonly title: string; readonly detail: string } | null {
  return statuses.length === 0
    ? null
    : {
        label: `Pi · ${statuses.map((status) => status.text).join(" · ")}`,
        title: "Pi",
        detail: statuses.map((status) => status.text).join("\n\n"),
      };
}

export function forceStopQuestion(resolve: M = mSource) {
  return {
    title: resolve(msg("Force stop the agent?")),
    message: resolve(
      msg(
        "It has not answered Stop. Force stop ends the turn and kills the agent's processes, unless other working threads share them.",
      ),
    ),
    confirmText: resolve(msg("Force stop")),
  };
}

/** What to say after a force stop that left the agent's process running, else null. */
export function forceStopNotice(
  result: Pick<OrchestrationV2ForceStopThreadResult, "outcome" | "sharedWithThreadIds">,
  resolve: M = mSource,
): { readonly title: string; readonly message?: string } | null {
  if (result.outcome === "releasing") {
    return { title: resolve(msg("Turn stopped; the agent is still shutting down")) };
  }
  if (result.outcome !== "shared") return null;
  const count = result.sharedWithThreadIds.length;
  return {
    title: resolve(msg("Turn stopped; the agent process kept running")),
    message: resolve(
      msg`${plural(
        { count },
        {
          "=0": "It is shared with other working threads. Stop those to free it.",
          one: part`It is shared with ${{ count }} working thread. Stop that thread to free it.`,
          other: part`It is shared with ${{ count }} working threads. Stop those to free it.`,
        },
      )}`,
    ),
  };
}
