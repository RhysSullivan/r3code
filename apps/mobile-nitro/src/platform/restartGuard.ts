// What an update must not cut off by starting the JavaScript anew, such as a message on its way out.

let holds = 0;
const waiting = new Set<() => void>();

/** Holds a restart back until the returned function runs. */
export function holdRestart(): () => void {
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds > 0) return;
    for (const resume of waiting) resume();
    waiting.clear();
  };
}

export function isRestartHeld(): boolean {
  return holds > 0;
}

/** Resolves once nothing holds the restart back, or after `timeoutMs`. */
export function restartReleased(timeoutMs: number): Promise<void> {
  if (holds === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      waiting.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    waiting.add(finish);
  });
}
