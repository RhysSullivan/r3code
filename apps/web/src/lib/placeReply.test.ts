import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  clearComposerDraftsEnvironment,
  type ComposerImageAttachment,
  composerTargetKey,
  openReplyDraftOf,
  partializeComposerDraftStoreState,
  replyDraftRefFromKey,
  shownDraftTarget,
  useComposerDraftStore,
} from "../composerDraftStore";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
} from "../components/chat/preparingComposerImages";
import { responseContextRecord } from "./composerContextRecords";
import {
  closeReply,
  closeReplyAtEnd,
  closeReplyIn,
  closeReplyOnLeaving,
  placeReply,
  replyInstead,
} from "./placeReply";

const chat = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat:1") };
const key = scopedThreadKey(chat);
const quoteOf = (id: string) =>
  responseContextRecord({
    citation: {
      version: 1,
      ...chat,
      messageId: MessageId.make(id),
      text: "May I order the hoses?",
      start: 0,
      end: 22,
      prefix: "",
      suffix: "",
    },
    itemId: TurnItemId.make(id),
    subagents: [],
  });
const hoses = quoteOf("asked:hoses");
const beds = quoteOf("asked:beds");
const drafts = () => useComposerDraftStore.getState();
/** What the chat's composer shows. */
const shown = () => {
  const draft = drafts().getComposerDraft(shownDraftTarget(chat));
  return [draft?.replyTo?.citation.messageId ?? null, draft?.prompt ?? ""];
};
const write = (text: string) => drafts().setPrompt(shownDraftTarget(chat), text);
const saved = () =>
  JSON.parse(JSON.stringify(partializeComposerDraftStoreState(drafts()))) as ReturnType<
    typeof partializeComposerDraftStoreState
  >;
/** The app starts again with what was saved. */
const restart = () => {
  const { merge } = useComposerDraftStore.persist.getOptions();
  const state = merge!(saved(), useComposerDraftStore.getInitialState());
  useComposerDraftStore.setState(state, true);
};
const row = (id: string) =>
  ({
    item: { type: "user_message", messageId: MessageId.make(id), createdBy: "user" },
  }) as unknown as ThreadStructureVisibleTurnItem;
const image = (id: string): ComposerImageAttachment => ({
  type: "image",
  id,
  name: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 3,
  previewUrl: `data:image/png;base64,${id}`,
  file: new File(["png"], `${id}.png`, { type: "image/png" }),
});

beforeEach(() => useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true));

describe("the draft of a reply to an opened message", () => {
  it("is its own for every message, with its attachments, beside the chat's", () => {
    write("Water the herbs");
    placeReply(chat, hoses);
    expect(shown()).toEqual(["asked:hoses", ""]);
    write("Yes, the green ones");
    drafts().addImage(shownDraftTarget(chat), image("hose"));
    placeReply(chat, beds);
    expect(shown()).toEqual(["asked:beds", ""]);
    write("Not yet");
    placeReply(chat, hoses);
    expect(shown()).toEqual(["asked:hoses", "Yes, the green ones"]);
    expect(
      drafts()
        .getComposerDraft(shownDraftTarget(chat))
        ?.images.map(({ id }) => id),
    ).toEqual(["hose"]);
    closeReply();
    expect(shown()).toEqual([null, "Water the herbs"]);
    placeReply(chat, beds);
    expect(shown()).toEqual(["asked:beds", "Not yet"]);
  });

  it("gives way to the chat's own once the user is in another chat, or opens this one itself", () => {
    write("Water the herbs");
    closeReplyOnLeaving(key);
    placeReply(chat, hoses);
    write("Yes");
    // On the way to it, a chat before it can still come on screen.
    closeReplyOnLeaving(key);
    expect(shown()).toEqual(["asked:hoses", "Yes"]);
    closeReplyOnLeaving("env:other");
    expect(shown()).toEqual([null, "Water the herbs"]);
    placeReply(chat, hoses);
    closeReplyIn("env:other");
    expect(shown()).toEqual(["asked:hoses", "Yes"]);
    closeReplyIn(key);
    expect(shown()).toEqual([null, "Water the herbs"]);
  });

  it("goes at the end of the chat only while nothing is written, unless the user meant it", () => {
    const newer = () => [row("asked:hoses"), row("newer")];
    placeReply(chat, hoses);
    closeReplyAtEnd("env:other", newer);
    closeReplyAtEnd(key, () => [row("before"), row("asked:hoses")]);
    expect(shown()).toEqual(["asked:hoses", ""]);
    closeReplyAtEnd(key, newer);
    expect(shown()).toEqual([null, ""]);

    placeReply(chat, hoses);
    write("Yes");
    closeReplyAtEnd(key, newer);
    expect(shown()).toEqual(["asked:hoses", "Yes"]);

    write("");
    drafts().setReplyTo(shownDraftTarget(chat), { ...hoses });
    closeReplyAtEnd(key, newer);
    expect(shown()).toEqual(["asked:hoses", ""]);
  });

  it("outlives a restart like any draft, but leaves nothing where nothing was written", () => {
    write("Water the herbs");
    placeReply(chat, beds);
    placeReply(chat, hoses);
    expect(Object.keys(saved().draftsByThreadKey)).toEqual([key]);
    write("Yes, the green ones");
    restart();
    expect(shown()).toEqual([null, "Water the herbs"]);
    placeReply(chat, hoses);
    expect(shown()).toEqual(["asked:hoses", "Yes, the green ones"]);
  });

  it("takes over a reply that was begun in the chat's own draft before", () => {
    write("Yes, the green ones");
    drafts().setReplyTo(chat, hoses);
    restart();
    expect(shown()).toEqual(["asked:hoses", "Yes, the green ones"]);
    placeReply(chat, beds);
    expect(shown()).toEqual(["asked:beds", ""]);
    placeReply(chat, hoses);
    expect(shown()).toEqual(["asked:hoses", "Yes, the green ones"]);
    closeReply();
    expect(shown()).toEqual([null, ""]);
  });

  it("is over once sent, and until then a reload finds it again", () => {
    write("Water the herbs");
    placeReply(chat, hoses);
    write("Yes");
    const target = shownDraftTarget(chat);
    drafts().clearComposerContent(target, { keepSavedUntil: new Promise(() => {}) });
    expect(shown()).toEqual([null, "Water the herbs"]);
    expect(saved().draftsByThreadKey[composerTargetKey(target)]).toMatchObject({
      prompt: "Yes",
      replyTo: hoses,
    });
  });

  it("keeps the model and the access mode with the chat", () => {
    placeReply(chat, hoses);
    const codex = ProviderInstanceId.make("codex");
    drafts().setModelSelection(shownDraftTarget(chat), { instanceId: codex, model: "gpt-6.3" });
    drafts().setRuntimeMode(shownDraftTarget(chat), "approval-required");
    closeReply();
    expect(drafts().getComposerDraft(chat)).toMatchObject({
      activeProvider: codex,
      runtimeMode: "approval-required",
    });
    expect(Object.keys(saved().draftsByThreadKey)).toEqual([key]);
  });

  it("keeps its place for what is still on its way when the user opens the next message", () => {
    placeReply(chat, hoses);
    const target = shownDraftTarget(chat);
    placeReply(chat, beds);
    // A dictation sent by itself reads the quote now, and a picture lands only now.
    expect(drafts().getComposerDraft(target)?.replyTo).toEqual(hoses);
    drafts().addImage(target, image("hose"));
    expect(drafts().getComposerDraft(shownDraftTarget(chat))?.images).toEqual([]);
    placeReply(chat, hoses);
    expect(shown()).toEqual(["asked:hoses", ""]);
    expect(drafts().getComposerDraft(target)?.images).toHaveLength(1);

    placeReply(chat, beds);
    const file = new File(["png"], "bed.png");
    addPreparingComposerImages(composerTargetKey(shownDraftTarget(chat)), [
      { id: "bed", name: "bed.png", file, hidden: false },
    ]);
    closeReplyAtEnd(key, () => [row("asked:beds"), row("newer")]);
    expect(shown()).toEqual(["asked:beds", ""]);
    replyInstead(shownDraftTarget(chat), hoses);
    expect(drafts().getComposerDraft(target)?.images).toHaveLength(1);
    cancelPreparingComposerImages(
      composerTargetKey({ ...chat, replyMessageId: MessageId.make("asked:beds") }),
    );
  });

  it("goes along when the user replies to another message instead", () => {
    placeReply(chat, hoses);
    write("Yes, by Friday");
    expect(replyInstead(shownDraftTarget(chat), beds)).toBe(true);
    expect(shown()).toEqual(["asked:beds", "Yes, by Friday"]);
    placeReply(chat, hoses);
    expect(shown()).toEqual(["asked:hoses", ""]);
    write("Green");
    // Each was begun before, so each keeps its own.
    replyInstead(shownDraftTarget(chat), beds);
    expect(shown()).toEqual(["asked:beds", "Yes, by Friday"]);

    // From the chat's own draft it opens what was begun, unless the user is writing something.
    closeReply();
    expect(replyInstead(chat, quoteOf("new"))).toBe(false);
    write("Water the herbs");
    expect(replyInstead(chat, hoses)).toBe(false);
    write("");
    expect(replyInstead(chat, hoses)).toBe(true);
    expect(shown()).toEqual(["asked:hoses", "Green"]);
  });

  it("is deleted with its chat, and with its machine", () => {
    const other = { ...chat, threadId: ThreadId.make("chat:2") };
    const begin = () => {
      for (const ref of [chat, other]) {
        placeReply(ref, hoses);
        drafts().setPrompt(shownDraftTarget(ref), "Yes");
      }
    };
    begin();
    drafts().clearDraftThread(chat);
    expect(Object.keys(drafts().draftsByThreadKey).map(replyDraftRefFromKey)).toEqual([
      { ...other, replyMessageId: "asked:hoses" },
    ]);
    expect(openReplyDraftOf(drafts(), chat)).toBeNull();
    begin();
    clearComposerDraftsEnvironment(EnvironmentId.make("elsewhere"));
    expect(Object.keys(drafts().draftsByThreadKey)).toHaveLength(2);
    clearComposerDraftsEnvironment(chat.environmentId);
    expect(drafts().draftsByThreadKey).toEqual({});
  });
});
