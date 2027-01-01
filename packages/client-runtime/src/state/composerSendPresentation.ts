import {
  alternateComposerDispatchAction,
  type ActiveTurnComposerAction,
  type ComposerDispatchMode,
} from "./composerDispatch.ts";
import { mSource, msg, type M, type Msg } from "gt-i18n";

export interface ComposerSendPresentation {
  readonly label: string;
  readonly icon:
    | "arrow.up"
    | "tray.and.arrow.up"
    | "checkmark"
    | "list.number"
    | "arrow.turn.left.up";
  readonly action: ActiveTurnComposerAction | null;
  readonly alternate: ActiveTurnComposerAction | null;
  readonly offersFollowUpChoice: boolean;
}

const ACTION_LABEL: Record<ActiveTurnComposerAction, string | Msg> = {
  queue: msg({ context: "verb, sends the message after the current turn" })`Queue`,
  steer: msg({ context: "verb, sends the message into the running turn" })`Steer`,
  restart: msg({ context: "verb, restarts the turn with the message" })`Restart`,
};

/** The choices that holding Send offers while the agent works. */
export const FOLLOW_UP_ACTION_LABEL: Record<ActiveTurnComposerAction, string | Msg> = {
  queue: msg({ context: "verb, send after the current turn" })`Queue`,
  steer: msg("Steer now"),
  restart: msg("Restart turn"),
};

export const FOLLOW_UP_ACTION_SUBTITLE: Record<ActiveTurnComposerAction, string> = {
  queue: msg("Run after the current turn"),
  steer: msg("Interrupt what the agent is doing"),
  restart: msg("Start the turn over with this message"),
};

export function resolveComposerSendPresentation(
  input: {
    readonly editingQueuedMessage: boolean;
    readonly running: boolean;
    readonly canSteer: boolean;
    readonly followUpBehavior: ActiveTurnComposerAction;
    /** The message waits before it is delivered: offline, or behind the thread's queue. */
    readonly deliveryDeferred: boolean;
  },
  resolve: M = mSource,
): ComposerSendPresentation {
  if (input.editingQueuedMessage) {
    return {
      label: resolve(msg("Update queued message")),
      icon: "checkmark",
      action: null,
      alternate: null,
      offersFollowUpChoice: false,
    };
  }
  if (!input.running) {
    return {
      label: input.deliveryDeferred
        ? resolve(ACTION_LABEL.queue)
        : resolve(msg({ context: "verb, sends the message" })`Send`),
      icon: input.deliveryDeferred ? "tray.and.arrow.up" : "arrow.up",
      action: null,
      alternate: null,
      offersFollowUpChoice: false,
    };
  }
  const action: ActiveTurnComposerAction = input.canSteer ? input.followUpBehavior : "queue";
  const alternate = alternateComposerDispatchAction(action);
  return {
    label: resolve(ACTION_LABEL[action]),
    icon: action === "steer" ? "arrow.turn.left.up" : "list.number",
    action,
    alternate: input.canSteer ? alternate : null,
    offersFollowUpChoice: input.canSteer,
  };
}

/**
 * The mode a send carries, or null for one that starts a turn. While a turn is being set up, a
 * message meant to steer joins it once it has started. Only one meant to queue waits for its end.
 */
export function resolveFollowUpDispatchMode(
  action: ComposerDispatchMode,
  setupRunning: boolean,
): ComposerDispatchMode | null {
  return action === "auto" && !setupRunning ? null : action;
}
