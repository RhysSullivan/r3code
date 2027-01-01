import { useAtomValue } from "@effect/atom-react";
import { responsibilityDraft } from "@t3tools/client-runtime/responsibilities";
import * as Atom from "effect/reactivity/Atom";

import { draftAttachmentsAtom } from "../../state/composerAttachments.ts";
import { composerDraftsAtom } from "../../state/composerDrafts.ts";

/** Whether any of these composers, by key and joined by newlines, holds something unsent. */
const anyUnsentDraftAtom = Atom.family((joinedKeys: string) => {
  const keys = joinedKeys === "" ? [] : joinedKeys.split("\n");
  return Atom.make((get) =>
    keys.some(
      (key) =>
        get(draftAttachmentsAtom(key)).length > 0 ||
        // Opening a list's entry names it in the draft. That alone is nobody's draft.
        responsibilityDraft(get(composerDraftsAtom)[key]?.text ?? "", null).trim() !== "",
    ),
  ).pipe(Atom.withLabel("nitro:any-unsent-draft"));
});

/** Whether something the user wrote waits unsent in any of these chats, by `scopedThreadKey`. */
export const useAnyUnsentDraft = (threadKeys: ReadonlyArray<string>): boolean =>
  useAtomValue(anyUnsentDraftAtom(threadKeys.join("\n")));
