import { RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadFeed } from "../work-log/threadFeed.ts";
import {
  captainRowLine,
  captainStoppedUnanswered,
  selectCaptainConversation,
  undoCaptainMove,
} from "./captain.ts";

const at = DateTime.makeUnsafe("2026-12-28T12:00:00.000Z");
const captain = { promotedAt: "2026-12-28T11:00:00.000Z" };
const threadId = ThreadId.make("captain");

type QuestionItem = Extract<
  OrchestrationV2ProjectedTurnItem["item"],
  { readonly type: "user_input_request" }
>;

function question(overrides: Partial<QuestionItem> = {}): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make("asked");
  const requestId = RuntimeRequestId.make("request");
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: id,
    item: {
      id,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "waiting",
      title: null,
      startedAt: at,
      completedAt: null,
      updatedAt: at,
      type: "user_input_request",
      requestId,
      responseMode: "message",
      questions: [
        {
          id: "question",
          header: "Question",
          question: "Which store first?",
          options: [
            { label: "App Store", description: "App Store" },
            { label: "Google Play", description: "Google Play" },
          ],
        },
      ],
      ...overrides,
    },
  };
}

describe("a question an older server stored beside a captain's message", () => {
  it("reads as another message, before and after the user's reply closes it", () => {
    for (const status of ["waiting", "cancelled"] as const) {
      const shown = selectCaptainConversation([question({ status })], captain);
      expect(buildThreadFeed(shown)).toMatchObject([
        { type: "sent-message", text: "Which store first?\n\n- App Store\n- Google Play" },
      ]);
    }
  });

  it("is not shown twice once answered, and one the composer asks stays there", () => {
    const answered = question({
      status: "completed",
      questionAnswer: {
        requestId: RuntimeRequestId.make("request"),
        answers: { question: "App Store" },
        attachmentsByQuestionId: {},
      },
    });
    const { responseMode: _mode, ...blocking } = question().item as QuestionItem;
    expect(selectCaptainConversation([answered], captain)).toEqual([]);
    expect(selectCaptainConversation([{ ...question(), item: blocking }], captain)).toEqual([]);
  });

  it("counts as the captain's answer", () => {
    const shown = selectCaptainConversation([question()], captain);
    expect(captainStoppedUnanswered(shown, false)).toBe(false);
  });
});

describe("the line under a captain's title", () => {
  const row = {
    captain: { ...captain, status: "Watching the seedlings" },
    runningSubagentCount: 0,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    connectionPhase: "connected",
    runtime: null,
  } satisfies Parameters<typeof captainRowLine>[0];
  const rests = { running: false, unread: false };
  const text = (
    reasons: Parameters<typeof captainRowLine>[1],
    thread: Parameters<typeof captainRowLine>[0] = row,
  ) => captainRowLine(thread, reasons, mSource)?.text;

  it("shows only while something runs, its chat asks, or it is new to the user", () => {
    expect(text(rests)).toBeUndefined();
    expect(text({ ...rests, running: true })).toBe("Watching the seedlings");
    expect(text({ ...rests, unread: true })).toBe("Watching the seedlings");
    expect(text(rests, { ...row, hasPendingUserInput: true })).toBe("Watching the seedlings");
  });

  it("does not count a thread that only waits for a script", () => {
    const silent = { ...row, captain, runningSubagentCount: 1 };
    expect(text(rests, silent)).toBeUndefined();
    expect(text({ ...rests, unread: true }, silent)).toBeUndefined();
  });
});

describe("undoing where a thread is listed", () => {
  const project = ThreadId.make("project");
  const other = ThreadId.make("other");
  const startedFor = { threadId: project, title: "Store launch" };

  it("puts it back under the chat that listed it, without that chat running it", () => {
    const started = { startedFor, delegatedFrom: undefined };
    expect(undoCaptainMove({ from: project }, started)).toEqual({ listUnder: startedFor });
    expect(undoCaptainMove({ to: other }, started)).toEqual({ from: other, listUnder: startedFor });
    expect(undoCaptainMove({ listUnder: startedFor }, null)).toEqual({ from: project });
    // A worker of a project is run by it again.
    expect(undoCaptainMove({ from: project }, null)).toEqual({ to: project });
  });
});
