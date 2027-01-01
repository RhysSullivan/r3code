import * as Dialog from "../../components/ui/Dialog";
import { buildNewThreadLink, type LinkedPrompt } from "@t3tools/shared/promptLinks";
import { getMessages, msg, type M } from "gt-react-native";

import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { closeReply } from "../../state/open-reply";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  getComposerDraftSnapshot,
  replaceComposerDraftAttachments,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { voiceInputAtom } from "../voice-input/VoiceInputProvider";
import { linkedThreadDraftAction, promptLinkNotice } from "./prompt-link-model";

export function showPromptLinkNotice(m: M, notice: string): void {
  Dialog.alert(m(msg("Prompt from a link")), notice);
}

function replaceDraftWithPrompt(draftKey: string, text: string): void {
  // The prompt is the chat's own draft, which has to show for the user to read it.
  closeReply();
  replaceComposerDraftAttachments(draftKey, []);
  setComposerDraftText(draftKey, text);
}

export async function applyLinkedPromptToThreadDraft(
  draftKey: string,
  prompt: LinkedPrompt,
): Promise<void> {
  const m = await getMessages();
  try {
    await waitForComposerDraftsLoaded();
  } catch {
    Dialog.alert(
      m(msg("Could not open link")),
      m(msg("Drafts could not be loaded, so the prompt was not added.")),
    );
    return;
  }
  const notice = promptLinkNotice({ hiddenCharacters: prompt.hiddenCharacters }, m);
  const draft = getComposerDraftSnapshot(draftKey);
  const action = linkedThreadDraftAction(draft.text, prompt.text, draft.attachments.length > 0);
  if (action !== "ask") {
    if (action === "fill") replaceDraftWithPrompt(draftKey, prompt.text);
    showPromptLinkNotice(m, notice);
    return;
  }
  Dialog.alert(m(msg("Linked prompt ready. Replace draft?")), notice, [
    { text: m(msg("Keep mine")), style: "cancel" },
    {
      text: m(msg({ context: "verb, replaces the draft" })`Replace`),
      onPress: () => {
        // A voice note belongs to the replaced draft; dictation still goes into the new text.
        const { session } = appAtomRegistry.get(voiceInputAtom);
        if (session.getSnapshot().rawAudio) session.cancel(draftKey);
        replaceDraftWithPrompt(draftKey, prompt.text);
      },
    },
  ]);
}

export async function copyPromptLink(prompt: string): Promise<void> {
  const m = await getMessages();
  if (!(await tryCopyTextWithHaptic(buildNewThreadLink({ prompt }), { target: "prompt link" }))) {
    Dialog.alert(m(msg("Could not copy")), m(msg("Try again.")));
  }
}
