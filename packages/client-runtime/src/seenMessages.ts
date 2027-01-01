// oxlint-disable effecttsgo/global-timers -- Clients start this from input handlers, outside an Effect runtime.
/** Long enough to read a line, and not only to pass through on the way to another chat. */
const LOOK_MS = 2_000;
const CHECK_MS = 1_000;
/** So long after the user touched something, what they see is what they look at. */
const THERE_MS = 5_000;
/** Seen again counts again, as for something that was put off and came back. */
const SAY_AGAIN_MS = 60_000;

interface Span {
  readonly top: number;
  readonly bottom: number;
}

/** Whether enough of a message is in view to have been read, all in the same coordinates. */
export const isInFront = (message: Span, view: Span): boolean => {
  const height = message.bottom - message.top;
  const shown = Math.min(message.bottom, view.bottom) - Math.max(message.top, view.top);
  return height > 0 && shown > 0 && shown >= Math.min(height, view.bottom - view.top) / 2;
};

/**
 * Tells which messages the user had in front of them: in view for a moment, right after they did
 * something. To open a chat is not to see what is further up in it, and a chat left open shows
 * nobody what comes in.
 */
export function watchSeenMessages(options: {
  /** The ids in view now, none while something else is in front. */
  readonly inFront: () => ReadonlyArray<string>;
  readonly onSeen: (ids: ReadonlyArray<string>) => void;
}): { readonly onInput: () => void; readonly stop: () => void } {
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastInput = 0;
  let since = new Map<string, number>();
  const saidAt = new Map<string, number>();
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    since = new Map();
  };
  const check = () => {
    const at = performance.now();
    if (at - lastInput > THERE_MS) return stop();
    since = new Map(options.inFront().map((id) => [id, since.get(id) ?? at]));
    const seen = [...since].flatMap(([id, from]) =>
      at - from >= LOOK_MS && at - (saidAt.get(id) ?? Number.NEGATIVE_INFINITY) >= SAY_AGAIN_MS
        ? [id]
        : [],
    );
    if (seen.length === 0) return;
    for (const [id, said] of saidAt) if (at - said >= SAY_AGAIN_MS) saidAt.delete(id);
    for (const id of seen) saidAt.set(id, at);
    options.onSeen(seen);
  };
  return {
    onInput: () => {
      lastInput = performance.now();
      if (timer !== undefined) return;
      timer = setInterval(check, CHECK_MS);
      check();
    },
    stop,
  };
}
