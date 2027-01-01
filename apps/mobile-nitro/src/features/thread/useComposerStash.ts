import { useAtomValue } from "@effect/atom-react";
import {
  type PromptStashAction,
  promptStashProblem,
  type StashedPrompt,
} from "@t3tools/client-runtime/state/prompt-stash";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import type { RefObject } from "react";

import { m as mNow } from "../../i18n/messages.ts";
import { flushDraftEditor } from "../../state/openReply.ts";
import { changePromptStash, stashedPromptsAtom } from "../../state/promptStash.ts";
import { alert, showAlert } from "../../ui/uikit.ts";

export interface ComposerStash {
  readonly prompts: ReadonlyArray<StashedPrompt>;
  readonly hasContent: boolean;
  readonly onStash: () => void;
  readonly onOpen: (prompt: StashedPrompt) => void;
}

/** The attachment button's prompt stash, or undefined while the draft is about to change by itself. */
export function useComposerStash(input: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly hasContent: boolean;
  readonly available: boolean;
  /** Held while a prompt moves, so no send takes the draft meanwhile. */
  readonly inFlightRef: RefObject<boolean>;
}): ComposerStash | undefined {
  const { draftKey, environmentId, hasContent, inFlightRef } = input;
  const prompts = useAtomValue(stashedPromptsAtom(environmentId));
  if (!input.available) return undefined;
  const change = async (action: PromptStashAction) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (action.kind !== "delete") flushDraftEditor(draftKey);
    const result = await changePromptStash(environmentId, draftKey, action).catch(
      () => "failed" as const,
    );
    inFlightRef.current = false;
    const problem = promptStashProblem(result, mNow);
    if (problem !== null) alert(problem, "");
  };
  return {
    prompts,
    hasContent,
    onStash: () => void change({ kind: "stash" }),
    onOpen: async (prompt) => {
      const chosen = await showAlert(mNow(msg("Stashed prompt")), prompt.preview, [
        { title: mNow(msg("Cancel")), style: "cancel" },
        { title: mNow(msg("Delete")), style: "destructive" },
        { title: hasContent ? mNow(msg("Swap with current draft")) : mNow(msg("Restore")) },
      ]);
      if (chosen === 1) await change({ kind: "delete", key: prompt.id });
      if (chosen === 2) await change({ kind: "restore", key: prompt.id });
    },
  };
}
