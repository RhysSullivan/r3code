import { describe, expect, it } from "vite-plus/test";

import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import {
  ComposerContextId,
  type ComposerContextRecord,
  type OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { resolveQueuedEditPayload, type QueuedRunEdit } from "./queuedMessage.ts";
const image = (id: string): ChatAttachment => ({
  type: "image",
  id: ChatAttachmentId.make(id),
  name: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 10,
});

function edit(attachments: ReadonlyArray<ChatAttachment>): QueuedRunEdit {
  return {
    runId: RunId.make("run-1"),
    messageId: MessageId.make("message-1"),
    originalText: "original",
    existingAttachments: attachments,
  };
}

function record(attachment: ChatAttachment, index: number): ComposerContextRecord {
  const binding = {
    version: 1,
    contextId: ComposerContextId.make(`ctx-${index}`),
    label: attachment.name,
    attachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  } as const;
  return attachment.type === "image" ? { ...binding, kind: "image" } : { ...binding, kind: "file" };
}

function context(attachmentIds: ReadonlyArray<string>): OrchestrationMessageContext {
  return { version: 1, records: attachmentIds.map((id, index) => record(image(id), index)) };
}

describe("resolveQueuedEditPayload", () => {
  it("resends the kept server attachments ahead of the newly uploaded ones", () => {
    const payload = resolveQueuedEditPayload({
      edit: edit([image("kept")]),
      draftContext: undefined,
      draftAttachments: [{ id: "draft-1" }],
      uploaded: [image("uploaded")],
    });

    expect(payload.attachments.map((attachment) => attachment.id)).toEqual(["kept", "uploaded"]);
  });

  it("rebinds context records from the draft's ids to the uploaded ones", () => {
    const payload = resolveQueuedEditPayload({
      edit: edit([]),
      draftContext: context(["draft-1"]),
      draftAttachments: [{ id: "draft-1" }],
      uploaded: [image("uploaded")],
    });

    expect(payload.context?.records).toEqual([
      expect.objectContaining({ attachmentId: "uploaded" }),
    ]);
  });

  it("drops the record of an attachment the user removed", () => {
    const payload = resolveQueuedEditPayload({
      edit: edit([image("kept")]),
      draftContext: context(["kept", "gone"]),
      draftAttachments: [],
      uploaded: [],
    });

    expect(payload.attachments.map((attachment) => attachment.id)).toEqual(["kept"]);
    expect(payload.context?.records).toEqual([expect.objectContaining({ attachmentId: "kept" })]);
  });

  it("sends an empty context when the user removed the message's only record", () => {
    const notes: ChatAttachment = { ...image("notes"), type: "file", mimeType: "text/plain" };
    const chip = record(notes, 0);
    const originalText = `Summarize ${formatComposerContextReference(chip)}`;
    const payload = resolveQueuedEditPayload({
      edit: { ...edit([notes]), originalText, context: { version: 1, records: [chip] } },
      draftContext: undefined,
      draftAttachments: [],
      uploaded: [],
    });

    expect(payload.attachments).toEqual([]);
    expect(payload.context).toEqual({ version: 1, records: [] });
  });
});
