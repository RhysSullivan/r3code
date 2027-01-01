// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Plain callbacks that both mobile clients run outside an Effect runtime.
/** What an app keeps in hand while an over-the-air update restarts it: the open page and the place in a chat. */
export interface ReadingPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly throughEntryId?: string;
}

/** Whether a value read back from the handoff file may name a chat, a computer or a row. */
export function isReloadId(value: unknown): value is string {
  return (
    typeof value === "string" && /^[\w.:-]{1,512}$/.test(value) && value !== "." && value !== ".."
  );
}

/** Copies only the known fields, on capture and on read, so nothing else is ever written or trusted. */
export function safeReadingPosition(
  anchor: ReadingPosition | undefined,
): ReadingPosition | undefined {
  if (
    !anchor ||
    !isReloadId(anchor.rowId) ||
    !Number.isFinite(anchor.offsetWithinRow) ||
    Math.abs(anchor.offsetWithinRow) >= 1_000_000
  )
    return;
  return {
    rowId: anchor.rowId,
    offsetWithinRow: anchor.offsetWithinRow,
    ...(isReloadId(anchor.throughEntryId) ? { throughEntryId: anchor.throughEntryId } : {}),
  };
}

export interface ReloadReader {
  environmentId: string;
  threadId: string;
  read: () => ReadingPosition | undefined;
}
let reader: ReloadReader | undefined;
export function registerReloadReader(current: ReloadReader) {
  reader = current;
  return () => {
    if (reader === current) reader = undefined;
  };
}
/** Where the reader is in that chat, if it is the one on screen. */
export function readReloadPosition(environmentId: unknown, threadId: unknown) {
  return reader && reader.environmentId === environmentId && reader.threadId === threadId
    ? reader.read()
    : undefined;
}

export interface ReloadFile {
  readonly exists: boolean;
  textSync(): string;
  delete(): void;
  write(data: string): void;
}
export interface ReloadContext {
  /** Restarts of the JavaScript in this process. Zero in a new process. */
  restartCount: number;
  file: () => ReloadFile;
}

// Keep the handoff synchronous so nothing can foreground the app between the safety check and reload.
export function saveReload(context: ReloadContext, capture: () => object | undefined) {
  try {
    const file = context.file();
    if (file.exists) file.delete();
    const page = capture();
    if (!page) return;
    file.write(JSON.stringify({ page, time: Date.now(), restart: context.restartCount + 1 }));
    return () => {
      try {
        file.delete();
      } catch {
        /* Cold launches always discard this file. */
      }
    };
  } catch {
    // Losing the viewport must never prevent installing a signed update.
    return;
  }
}

/** The page saved right before this restart, unchecked. `parse` must rebuild it from known fields. */
export function takeReload<Page>(
  context: ReloadContext,
  initialURL: string | null,
  parse: (page: any) => Page | undefined,
): Page | undefined {
  try {
    const file = context.file();
    if (!file.exists) return;
    const raw = file.textSync();
    file.delete();
    if (initialURL || !(context.restartCount > 0) || raw.length > 4096) return;
    const { restart, time, page } = JSON.parse(raw);
    const age = Date.now() - time;
    if (restart !== context.restartCount || !Number.isFinite(time) || age < 0 || age > 60_000)
      return;
    return parse(page);
  } catch {
    return;
  }
}

let prepare: (() => (() => void) | undefined) | undefined;
export function registerReloadCapture(capture: typeof prepare) {
  prepare = capture;
}
export async function reloadWithPage(reload: () => Promise<void>) {
  const discard = prepare?.();
  try {
    await reload();
  } catch (error) {
    discard?.();
    throw error;
  }
}

let pending: { environmentId: string; threadId: string; position: ReadingPosition } | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
export function subscribeReloadPosition(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function cancelReloadPosition() {
  if (!pending) return;
  if (expiry !== undefined) clearTimeout(expiry);
  expiry = undefined;
  pending = undefined;
  for (const notify of listeners) notify();
}
export function reloadPosition(environmentId: string, threadId: string) {
  return pending?.environmentId === environmentId && pending.threadId === threadId
    ? pending.position
    : undefined;
}

/** Hands a place over to the chat that is about to open. It is dropped if that takes too long. */
export function setReloadPosition(
  environmentId: string,
  threadId: string,
  position: ReadingPosition,
) {
  cancelReloadPosition();
  pending = { environmentId, threadId, position };
  expiry = setTimeout(cancelReloadPosition, 30_000);
}
