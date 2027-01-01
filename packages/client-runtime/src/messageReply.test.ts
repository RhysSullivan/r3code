import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId, type ResponseContextRecord } from "@t3tools/contracts/composerContext";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { messageReply, splitMessageReplies, replyOrigins, replyPreview } from "./messageReply.ts";

const citation = {
  version: 1 as const,
  environmentId: EnvironmentId.make("studio"),
  threadId: ThreadId.make("garden"),
  messageId: MessageId.make("asked"),
  text: "The drip hoses arrive on Friday.",
  start: 0,
  end: 32,
  prefix: "",
  suffix: "",
};
const record: ResponseContextRecord = {
  version: 1,
  kind: "response",
  contextId: ComposerContextId.make("response_asked"),
  // Cut off, as the web does it.
  label: "The drip ho",
  citation,
  itemId: TurnItemId.make("asked"),
};
const reference = formatComposerContextReference(record);

describe("messageReply", () => {
  it("takes the quote off the user's words, in the form of a phone and of the web", () => {
    const expected = { citation, label: citation.text, text: "Why not Thursday?" };
    expect(messageReply(`${serializeAssistantCitation(citation)} Why not Thursday?`)).toEqual(
      expected,
    );
    expect(messageReply(`${reference} Why not Thursday?`, [record])).toEqual(expected);
  });

  it("marks a reply it only knows the start of as cut off", () => {
    expect(messageReply(`${reference} Why?`)).toEqual({
      citation: null,
      label: "The drip ho…",
      text: "Why?",
    });
  });

  it("counts a comment on the quote as the user's words", () => {
    const quote = serializeAssistantCitation({ ...citation, comment: "Too late" });
    expect(messageReply(`${quote} Call them`)).toEqual({
      citation,
      label: citation.text,
      text: "Too late\nCall them",
    });
  });

  it("finds no reply where a message only mentions one later", () => {
    expect(messageReply(`See ${reference}`, [record])).toBeNull();
    expect(messageReply("Hello")).toBeNull();
  });
});

describe("reply references in chat", () => {
  const quote = serializeAssistantCitation(citation);
  const prompt = (text: string, id = "question", runId = "run") => ({
    id,
    kind: "message",
    message: { id: MessageId.make(id), role: "user", text, runId },
  });
  const answer = {
    kind: "message",
    id: "row",
    message: { id: MessageId.make("answer"), role: "assistant", text: "Yes.", runId: "run" },
  };
  const sent = { type: "sent-message", id: "sent-message:row", itemId: "tool-id", runId: "run" };

  it("keeps comments and unrelated chips while lifting multiple phone and desktop quotes, once each", () => {
    const other = serializeAssistantCitation({
      ...citation,
      threadId: ThreadId.make("plants"),
      comment: "A day late",
    });
    const text =
      other + " " + quote + " " + reference + " What about [soil](t3-context://v1/file/soil)?";
    const split = splitMessageReplies(text, [record]);
    expect(split.text).toBe("A day late\nWhat about [soil](t3-context://v1/file/soil)?");
    expect(split.references.map((ref) => ref.target?.threadId)).toEqual(["plants", "garden"]);
    expect(splitMessageReplies(reference + " Why?").references).toMatchObject([
      { target: null, preview: "Original message unavailable" },
    ]);
  });
  it("makes a short readable line from tables, images, long text and files alone", () => {
    expect(
      replyPreview("| **Beds** | Price |\n| --- | --- |\n| [Cedar](https://example.org) | $12 |"),
    ).toBe("Beds · Price Cedar · $12");
    expect(replyPreview("![Before](/a.png)\n\n# Six pots")).toBe("Before Six pots");
    expect(replyPreview("![](/a.png)")).toBe("Image");
    expect(replyPreview(ATTACHMENT_ONLY_BOOTSTRAP_PROMPT, "garden.pdf")).toBe("garden.pdf");
    expect(replyPreview("a".repeat(179) + "🌱")).toBe("a".repeat(179) + "…");
  });
  it("omits ordinary adjacent messages, ignores work and ties separated answers to their own turn", () => {
    const ordinary = prompt("How tall?");
    expect(replyOrigins([ordinary, { id: "work", kind: "work" }, answer], new Map()).size).toBe(0);
    expect(
      replyOrigins([ordinary, prompt("New question", "other", "other-run"), answer], new Map()).get(
        "answer",
      ),
    ).toEqual([{ id: "question", preview: "How tall?" }]);
    expect(
      replyOrigins(
        [ordinary, { ...answer, message: { ...answer.message, runId: "other" } }],
        new Map(),
      ).size,
    ).toBe(0);
  });
  it("shows replies to replies above the answer or the captain's sent message", () => {
    for (const source of [quote, reference]) {
      const messages = [prompt(source + " How tall?")];
      expect(replyOrigins([...messages, answer], new Map()).get("answer")).toEqual([
        { id: "question", preview: "How tall?" },
      ]);
      expect(replyOrigins([...messages, sent], new Map()).get("tool-id")).toEqual([
        { id: "question", preview: "How tall?" },
      ]);
    }
  });
  it("keeps the reference off progress notes as they arrive, even when a turn pauses for input", () => {
    const user = prompt(quote + " How tall?");
    const working = {
      ...answer,
      message: { ...answer.message, id: MessageId.make("working"), text: "Checking." },
    };
    expect(replyOrigins([user, working, answer], new Map(), "run").size).toBe(0);
    expect([...replyOrigins([user, working, answer], new Map()).keys()]).toEqual(["answer"]);
    expect([...replyOrigins([user, working, sent], new Map(), "run").keys()]).toEqual(["tool-id"]);
  });
  it("uses the notification's specific replies across runs, even outside the loaded chat", () => {
    const originals = [
      { id: MessageId.make("first"), preview: "Friday?" },
      { id: MessageId.make("second"), preview: "Or Saturday?" },
    ];
    expect(
      replyOrigins([prompt("Wrong turn"), sent], new Map([["tool-id", originals]])).get("tool-id"),
    ).toEqual(originals);
  });
});
