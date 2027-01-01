import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { openingFromRow } from "./messageOpenings.ts";
import { openedMessagePage } from "./threadViewport.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createOpenedChatEnd,
  messageJumpDelta,
  finishThreadMessageJump,
  keepThreadMessageJump,
  pendingJumpOf,
  requestThreadMessageJump,
} from "./threadMessageJump.ts";

describe("a jump whose message still loads", () => {
  it("lapses unless its thread shows, and then waits until it ends", () => {
    vi.useFakeTimers();
    try {
      const ask = () => {
        requestThreadMessageJump("thread", MessageId.make("message"));
        return pendingJumpOf("thread")!;
      };
      ask();
      vi.advanceTimersByTime(31_000);
      expect(pendingJumpOf("thread")).toBeNull();
      const jump = ask();
      keepThreadMessageJump(jump);
      vi.advanceTimersByTime(600_000);
      expect(pendingJumpOf("thread")).toBe(jump);
      finishThreadMessageJump("thread");
      expect(pendingJumpOf("thread")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the end of a chat opened at a message", () => {
  it("stops at the bottom on a short answer and keeps its position as new messages arrive", () => {
    const target = { start: 430, height: 100, visible: 530, remaining: 0, landed: false };
    expect(messageJumpDelta({ ...target, start: 470, remaining: 40 })).toBe(40);
    expect(messageJumpDelta(target)).toBe(0);
    const landed = { ...target, landed: true, remaining: 800 };
    expect(messageJumpDelta(landed)).toBe(0);
    expect(messageJumpDelta({ ...landed, visible: 490 })).toBe(40);
    expect(messageJumpDelta({ ...landed, height: 900 })).toBe(366);
    expect(messageJumpDelta({ ...target, height: 900, remaining: 900 })).toBe(366);
    expect(messageJumpDelta({ ...target, start: -120 })).toBe(-184);
  });

  it("is not where what arrives has just filled the room below the message", () => {
    const end = createOpenedChatEnd();
    end.setRoom(300);
    end.rests();
    expect(end.isReached(true)).toBe(false);
    expect(end.isReached(false)).toBe(false);
    end.setRoom(0);
    expect(end.isReached(true)).toBe(false);
    expect(end.isReached(false)).toBe(false);
    expect(end.isReached(true)).toBe(true);
  });
});

describe("replacing a saved opening with live history", () => {
  it("does not swap under a drag, re-request the same page, or re-show it once the user left", () => {
    const threadId = ThreadId.make("chat");
    const messageId = MessageId.make("question");
    const known = { messageId, text: "Question from the list", at: "2026-12-31T01:02:03Z" };
    const jump = { threadKey: "chat", at: 1, messageId, known };
    const kept = openingFromRow(threadId, { ...known, text: "The full question" });
    const input = {
      threadId,
      jump,
      pendingJump: null,
      kept,
      isOwned: false,
      isLeft: false,
      isLoaded: false,
      isEnough: false,
      isMoving: false,
      showsOwnRows: true,
      askedFor: null,
    };
    expect(openedMessagePage(input).rows).toBe(kept.rows);
    expect(openedMessagePage({ ...input, kept: undefined }).rows).toEqual(
      openingFromRow(threadId, known).rows,
    );
    const arrived = { ...input, isLoaded: true };
    expect(openedMessagePage(arrived).asksFor).toBe(jump);
    const moving = openedMessagePage({ ...arrived, askedFor: jump, isMoving: true });
    expect(moving.asksFor).toBeNull();
    expect(moving.takesOver).toBeNull();
    expect(moving.rows).toBe(kept.rows);
    expect(openedMessagePage({ ...arrived, askedFor: jump }).takesOver).toBe(jump);
    expect(openedMessagePage({ ...input, isOwned: true }).rows).toBeNull();
    expect(openedMessagePage({ ...input, isLeft: true }).rows).toBeNull();
  });
});
