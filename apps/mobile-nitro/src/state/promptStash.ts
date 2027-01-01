import { saveDraftSelection } from "@t3tools/client-runtime/composer-editor/selection";
import {
  createPromptStash,
  type PromptStashAction,
  promptStashPrefix,
  type PromptStashResult,
  type StashedPrompt,
  stashedPrompts,
} from "@t3tools/client-runtime/state/prompt-stash";
import { isQueuedEditDraftKey } from "@t3tools/client-runtime/state/queued-edit-draft-key";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import * as Atom from "effect/reactivity/Atom";

import { randomUUID } from "../platform/native.ts";
import { discardAttachmentFiles } from "./attachmentCache.ts";
import { draftImportsPending } from "./composerAttachments.ts";
import {
  commitSavedDrafts,
  composerDraftsAtom,
  existingDraftFilesAtom,
  readSavedDraftState,
  runDraftWrite,
  type SavedDraftState,
  scheduleSave,
  writeSavedDrafts,
} from "./composerDrafts.ts";

/** What a stash keeps of a draft: not its model, its folder or its other settings. */
interface StashedContent {
  readonly text: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly files: SavedDraftState["files"][string] | undefined;
}

const NO_CONTENT: StashedContent = { text: "", records: [], files: undefined };

function fill(
  { drafts, files }: SavedDraftState,
  key: string,
  content: StashedContent,
): SavedDraftState {
  const { text, records } = content;
  const attachments = content.files?.attachments ?? [];
  const { [key]: _files, ...otherFiles } = files;
  const draft = drafts[key];
  return {
    drafts: {
      ...drafts,
      [key]: {
        ...draft,
        ...(draft?.newChatPicks ? { newChatPicks: { ...draft.newChatPicks, attachments } } : {}),
        text,
        records,
      },
    },
    files: content.files ? { ...otherFiles, [key]: content.files } : otherFiles,
  };
}

const movePromptStash = createPromptStash<SavedDraftState, StashedContent>({
  run: runDraftWrite,
  read: readSavedDraftState,
  count: ({ drafts }, prefix) => Object.keys(drafts).filter((key) => key.startsWith(prefix)).length,
  content: ({ drafts, files }, key) => {
    const { text, records } = drafts[key] ?? NO_CONTENT;
    const held = files[key]?.attachments.length ? files[key] : undefined;
    return text.trim() === "" && !held ? null : { text, records, files: held };
  },
  isSame: (before, after, key) =>
    before.drafts[key] === after.drafts[key] && before.files[key] === after.files[key],
  fill: (state, key, content) => fill(state, key, content ?? NO_CONTENT),
  add: fill,
  remove: ({ drafts, files }, key) => {
    const { [key]: _draft, ...otherDrafts } = drafts;
    const { [key]: _files, ...otherFiles } = files;
    return { drafts: otherDrafts, files: otherFiles };
  },
  newId: randomUUID,
  isBusy: draftImportsPending,
  write: writeSavedDrafts,
  commit: (state, change, draftKey) => {
    if ("filled" in change) {
      const text = change.filled?.text ?? "";
      saveDraftSelection(draftKey, text, { start: text.length, end: text.length });
    }
    commitSavedDrafts(state);
    if ("deleted" in change && change.deleted?.files)
      discardAttachmentFiles(change.deleted.files.attachments);
  },
  saveLater: scheduleSave,
});

export async function changePromptStash(
  environmentId: EnvironmentId,
  draftKey: string,
  action: PromptStashAction,
): Promise<PromptStashResult> {
  return isQueuedEditDraftKey(draftKey)
    ? "changed"
    : movePromptStash(environmentId, draftKey, action);
}

const samePrompts = (a: ReadonlyArray<StashedPrompt>, b: ReadonlyArray<StashedPrompt>) =>
  a.length === b.length &&
  a.every((prompt, index) => prompt.id === b[index]?.id && prompt.preview === b[index].preview);

/** The environment's stashed prompts, newest first. */
export const stashedPromptsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const prefix = promptStashPrefix(environmentId);
    const files = get(existingDraftFilesAtom);
    return stashedPrompts(
      Object.entries(get(composerDraftsAtom)).flatMap(([id, { text }]) =>
        id.startsWith(prefix)
          ? [{ id, text, fileNames: files[id]?.attachments.map((file) => file.name) ?? [] }]
          : [],
      ),
    );
  }).pipe(Atom.withEquality(samePrompts)),
);
