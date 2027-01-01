import { useAtomValue } from "@effect/atom-react";
import type { ActiveTurnComposerAction } from "@t3tools/client-runtime/state/composer-dispatch";
import * as Atom from "effect/reactivity/Atom";

import { composerDraftsAtom, readComposerDraft } from "./composerDrafts.ts";
import { appAtomRegistry } from "./registry.ts";

interface HeldSend {
  readonly followUp: ActiveTurnComposerAction | undefined;
  /** The draft now, of which only what comes before `end` was there when Send was pressed. */
  readonly text: string;
  readonly end: number;
}
const heldSendsAtom = Atom.make<Readonly<Record<string, HeldSend>>>({}).pipe(Atom.keepAlive);

/**
 * Whether a word only got its letters in order, capitals or an apostrophe, as from autocorrection.
 * Any other word may mean something else: a word swiped over a selected one also comes at once.
 */
function isRespelled(word: string, next: string): boolean {
  if (/\s/.test(word) || /\s/.test(next.trimEnd())) return false;
  const [from, to] = [word, next].map((text) => [
    ...text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""),
  ]);
  return from![0] === to![0] && from!.sort().join("") === to!.sort().join("");
}

/**
 * Where the message ends after an edit of the draft. Letters added or deleted inside it and corrected
 * words belong to it, words typed behind it don't. Null when what should go out is unclear: its end
 * was taken away, or other words were put in its place at once.
 */
function endAfterEdit(before: string, after: string, end: number): number | null {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  if (start >= end) return end;
  let tail = 0;
  while (tail < shorter - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const replaced = before.length - tail - start;
  const typed = after.length - tail - start;
  const newEnd = end + typed - replaced;
  if (start + replaced > end) return null;
  // A shorter text or one new letter at the end is the start of an edit that goes on behind it.
  if (start + replaced === end && typed < 2 && typed !== replaced) return null;
  if (replaced > 0 && typed > 0) {
    const from = start - /\S*$/.exec(before.slice(0, start))![0].length;
    const until = start + replaced + /^\S*/.exec(before.slice(start + replaced))![0].length;
    if (!isRespelled(before.slice(from, until), after.slice(from, until + typed - replaced)))
      return null;
  }
  return newEnd;
}

let following = false;
function followDrafts() {
  if (following) return;
  following = true;
  appAtomRegistry.subscribe(composerDraftsAtom, (drafts) => {
    for (const [key, held] of Object.entries(appAtomRegistry.get(heldSendsAtom))) {
      const text = drafts[key]?.text ?? "";
      if (text === held.text) continue;
      const end = endAfterEdit(held.text, text, held.end);
      if (end === null) cancelHeldSend(key);
      else setHeldSend(key, { ...held, text, end });
    }
  });
}

function setHeldSend(key: string, send: HeldSend) {
  appAtomRegistry.update(heldSendsAtom, (held) => ({ ...held, [key]: send }));
}

/**
 * A send pressed while a file is still being prepared. It goes out once the draft holds the file,
 * with the text of this moment; what is typed meanwhile stays as the next draft.
 */
export function holdSend(key: string, followUp: ActiveTurnComposerAction | undefined): void {
  followDrafts();
  const { text } = readComposerDraft(key);
  setHeldSend(key, { followUp, text, end: text.length });
}

export function useHasHeldSend(key: string): boolean {
  return useAtomValue(heldSendsAtom, (held) => held[key] !== undefined);
}

/** Lets go of the draft's held send, as when something else would now go out than was meant. */
export function cancelHeldSend(key: string): void {
  appAtomRegistry.update(heldSendsAtom, (held) => {
    if (held[key] === undefined) return held;
    const { [key]: _dropped, ...rest } = held;
    return rest;
  });
}

/** Hands over the draft's held send, if there still is one. */
export function takeHeldSend(key: string): HeldSend | undefined {
  const held = appAtomRegistry.get(heldSendsAtom)[key];
  cancelHeldSend(key);
  return held;
}
