import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  goesBackAsFar,
  goesOnAfter,
  isMessageItem,
  messageOpeningOf,
  openingAmong,
  openingFromRow,
  setMessageOpenings,
  subscribeMessageOpenings,
} from "./messageOpenings.ts";

const threadId = ThreadId.make("thread-1");
const said = (id: string, text = id) =>
  openingFromRow(threadId, {
    messageId: MessageId.make(id),
    text,
    at: "2026-12-29T20:43:30.000Z",
  }).rows[0]!;
const work = (id: string) =>
  ({
    ...said(id),
    item: { ...said(id).item, type: "command_execution" },
  }) as unknown as OrchestrationV2ProjectedTurnItem;

describe("openingFromRow", () => {
  it("shows what a row knows of a message as that message", () => {
    const { item } = said("turn-item:asked", "Can I print it?");
    expect(isMessageItem(item, "turn-item:asked")).toBe(true);
    expect(item.type === "dynamic_tool" && sentMessageFromToolItem(item)).toBe("Can I print it?");
    const own = openingFromRow(threadId, {
      messageId: MessageId.make("mine"),
      text: "Print it",
      at: "2026-12-29T20:43:30.000Z",
      by: "user",
    }).rows[0]!.item;
    expect(own).toMatchObject({ type: "user_message", text: "Print it" });
    expect(isMessageItem(own, "mine")).toBe(true);
  });
});

describe("goesOnAfter", () => {
  const wrote = (id: string, sender = {}) =>
    ({
      ...said(id),
      item: { ...said(id).item, type: "user_message", messageId: id, createdBy: "user", ...sender },
    }) as unknown as OrchestrationV2ProjectedTurnItem;

  it("is true once the user wrote or was sent something, not for work or other agents", () => {
    const agent = wrote("agent", { createdBy: "agent", senderThreadId: "thread-2" });
    const rows = [wrote("before"), said("asked"), work("work"), agent];
    expect(goesOnAfter(rows, "asked")).toBe(false);
    expect(goesOnAfter([...rows, wrote("mine")], "asked")).toBe(true);
    expect(goesOnAfter([...rows, said("newer")], "asked")).toBe(true);
    // Too far back to be loaded, so what is loaded came after it.
    expect(goesOnAfter(rows, "long ago")).toBe(true);
  });
});

describe("openingAmong", () => {
  it("keeps the message with some of what came before it and after it", () => {
    const rows = Array.from({ length: 40 }, (_, index) => [
      work(`work-${index}`),
      said(`said-${index}`),
    ]).flat();
    const ids = openingAmong(rows, "said-30")?.rows.map(({ item }) => item.id) ?? [];
    expect(ids.filter((id) => id.startsWith("said"))).toEqual(
      Array.from({ length: 14 }, (_, index) => `said-${22 + index}`),
    );
    expect(openingAmong(rows, "said-39")?.rows.at(-1)?.item.id).toBe("said-39");
    expect(openingAmong(rows, "said-99")).toBeNull();
  });
});

describe("goesBackAsFar", () => {
  const written = (id: string) =>
    ({
      ...said(id),
      item: { ...said(id).item, type: "assistant_message" },
    }) as unknown as OrchestrationV2ProjectedTurnItem;
  const chat = [work("w-0"), written("a-0"), said("s-0"), work("w-1"), said("s-1"), said("s-2")];

  it("is so once the first message that was kept is there, whatever work is missing", () => {
    expect(goesBackAsFar(chat, { rows: chat })).toBe(true);
    expect(goesBackAsFar(chat.slice(2), { rows: chat })).toBe(true);
    expect(goesBackAsFar(chat.slice(3), { rows: chat })).toBe(false);
  });

  it("counts what the agent wrote where that is how it answers", () => {
    const rows = [written("a-1"), work("w-2"), written("a-2")];
    expect(goesBackAsFar(rows, { rows })).toBe(true);
    expect(goesBackAsFar(rows.slice(1), { rows })).toBe(false);
  });
});

describe("messageOpeningOf", () => {
  it("finds what is kept of a message, and tells those who show it", () => {
    const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
    const heard = vi.fn();
    const stop = subscribeMessageOpenings(heard);
    const opening = { rows: [said("said-1")] };
    setMessageOpenings(ref, [["said-1", opening]]);
    expect(messageOpeningOf(ref, "said-1")).toBe(opening);
    expect(
      messageOpeningOf({ ...ref, threadId: ThreadId.make("other") }, "said-1"),
    ).toBeUndefined();
    setMessageOpenings(ref, [["said-1", null]]);
    expect(messageOpeningOf(ref, "said-1")).toBeUndefined();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });
});
