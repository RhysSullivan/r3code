import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { mSource, msg, type M } from "gt-i18n";

const PROMPT_STASH_LIMIT = 100;

export type PromptStashAction =
  | { readonly kind: "stash" }
  | { readonly kind: "restore" | "delete"; readonly key: string };

export type PromptStashResult = "full" | "changed" | "done";

/** A stashed prompt is a draft under a key of its own, so it is saved and cleaned up like one. */
export function promptStashPrefix(environmentId: EnvironmentId): string {
  return `${environmentId}:~prompt-stash~`;
}

/**
 * Moves prompts between a composer and the stash. The editor keeps its text until the write has
 * succeeded, and an edit made meanwhile wins. A failed write rejects.
 */
export function createPromptStash<State, Content>(store: {
  /** Runs `task` once the saved drafts are read, with no other write of them beside it. */
  readonly run: <T>(task: () => Promise<T>) => Promise<T>;
  readonly read: () => State;
  readonly count: (state: State, prefix: string) => number;
  /** What the draft holds, or null when that is nothing. */
  readonly content: (state: State, key: string) => Content | null;
  readonly isSame: (before: State, after: State, key: string) => boolean;
  /** Replaces what the draft holds and leaves its settings. */
  readonly fill: (state: State, key: string, content: Content | null) => State;
  readonly add: (state: State, key: string, content: Content) => State;
  readonly remove: (state: State, key: string) => State;
  readonly newId: () => string;
  /** Something is still on its way into the draft, such as a picked file. */
  readonly isBusy: (key: string) => boolean;
  readonly write: (state: State) => Promise<void>;
  readonly commit: (
    state: State,
    change: { readonly filled: Content | null } | { readonly deleted: Content | null },
    draftKey: string,
  ) => void;
  /** Writes what is in memory again, after a change that was given up. */
  readonly saveLater: () => void;
}) {
  return async (
    environmentId: EnvironmentId,
    draftKey: string,
    action: PromptStashAction,
  ): Promise<PromptStashResult> => {
    const prefix = promptStashPrefix(environmentId);
    if (action.kind !== "stash" && !action.key.startsWith(prefix)) return "changed";
    const before = store.read();
    return store.run(async () => {
      const current = store.read();
      const saved = action.kind === "stash" ? null : store.content(current, action.key);
      if (action.kind !== "stash" && saved === null) return "changed";
      const written = store.content(before, draftKey);
      if (action.kind === "stash") {
        if (written === null) return "changed";
        if (store.count(current, prefix) >= PROMPT_STASH_LIMIT) return "full";
      }
      const newKey = prefix + store.newId();
      const apply = (state: State) => {
        let next = state;
        if (action.kind !== "delete") next = store.fill(next, draftKey, saved);
        if (action.kind !== "stash") next = store.remove(next, action.key);
        if (action.kind !== "delete" && written !== null) next = store.add(next, newKey, written);
        return next;
      };
      const hasChanged = (live: State) =>
        (action.kind !== "stash" && !store.isSame(current, live, action.key)) ||
        (action.kind !== "delete" &&
          (!store.isSame(before, live, draftKey) || store.isBusy(draftKey)));
      if (hasChanged(current)) return "changed";
      await store.write(apply(current));
      const live = store.read();
      if (hasChanged(live)) {
        store.saveLater();
        return "changed";
      }
      store.commit(
        apply(live),
        action.kind === "delete" ? { deleted: saved } : { filled: saved },
        draftKey,
      );
      return "done";
    });
  };
}

export interface StashedPrompt {
  readonly id: string;
  /** One line for the menu. */
  readonly title: string;
  readonly preview: string;
}

/** The stash as its menu lists it, newest first. */
export function stashedPrompts(
  entries: ReadonlyArray<{
    readonly id: string;
    readonly text: string;
    readonly fileNames: ReadonlyArray<string>;
  }>,
): ReadonlyArray<StashedPrompt> {
  return entries
    .map(({ id, text, fileNames }) => {
      const preview =
        replaceComposerContextReferences(text, (chip) => chip.label).trim() || fileNames.join("\n");
      const title = preview.replace(/\s+/g, " ");
      return { id, title: title.length > 64 ? title.slice(0, 63) + "…" : title, preview };
    })
    .reverse();
}

/** What to tell the user after an action that did not go through, else null. */
export function promptStashProblem(
  result: PromptStashResult | "failed",
  resolve: M = mSource,
): string | null {
  switch (result) {
    case "failed":
      return resolve(msg("Could not save the prompt stash. Try again."));
    case "full":
      return resolve(msg("Restore or delete a stashed prompt to make room."));
    case "changed":
      return resolve(msg("The draft changed. Try again."));
    case "done":
      return null;
  }
}
