import type { LegendListRef } from "@legendapp/list/react-native";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  captureReadingPosition,
  reloadPageEntry,
  resolveThreadWorkGroupInitialScroll,
  resolveThreadFeedReflowAnchor,
  resolveThreadFeedSubmissionAnchor,
} from "@t3tools/client-runtime/thread-viewport";

describe("resolveThreadFeedSubmissionAnchor", () => {
  it("anchors the first user message in a thread", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "first-message",
        hasStartedTurn: false,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBe("first-message");
  });

  // regression: #7897 stop pushing follow-up messages to the top
  it("does not anchor a thread that has already started a turn", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "second-message",
        hasStartedTurn: true,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBeNull();
  });
});

describe("resolveThreadFeedReflowAnchor", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const positions = [0, 100, 2100];
  const sizes = [100, 2000, 50];
  const state = {
    start: 0,
    end: 2,
    positionAtIndex: (index: number) => positions[index]!,
    sizeAtIndex: (index: number) => sizes[index]!,
  };

  // regression: #45206 width changes anchor the passage under the reading line, not a row's top
  it("anchors the reading line's place inside a long row whose top is off screen", () => {
    expect(resolveThreadFeedReflowAnchor(rows, state, 1600)).toEqual({
      key: "b",
      ratio: 0.75,
      size: 2000,
    });
  });

  it("finds no anchor when the reading line is past the visible rows", () => {
    expect(resolveThreadFeedReflowAnchor(rows, state, 2150)).toBeUndefined();
  });
});

it("restores a paged row by id and within-row offset despite prepends and new messages", () => {
  const older = [
    { type: "message", id: "m" },
    { type: "run-fold", id: "fold" },
  ];
  const tail = [{ type: "message", id: "new" }];
  const state = { data: [...older, ...tail], isFollowingEnd: false, isAtEnd: false };
  const anchorVisibleContent = vi.fn(() => ({ key: "fold", offset: 182.5 }));
  const list = { getState: () => state, anchorVisibleContent } as unknown as LegendListRef;
  const position = captureReadingPosition(list);
  expect(anchorVisibleContent).toHaveBeenCalledWith({ hold: false });
  expect(position?.throughEntryId).toBe("m");
  expect(resolveThreadWorkGroupInitialScroll(tail, position)).toBeUndefined();
  expect(
    resolveThreadWorkGroupInitialScroll(
      [{ id: "before" }, ...older, ...tail, { id: "after" }],
      position,
    ),
  ).toEqual({ index: 2, viewOffset: -182.5 });
  state.isFollowingEnd = true;
  expect(captureReadingPosition(list)).toBeUndefined();
  state.isFollowingEnd = false;
  state.isAtEnd = true;
  expect(captureReadingPosition(list)).toBeUndefined();
  expect(anchorVisibleContent).toHaveBeenCalledOnce();
});

it("only asks once for the missing reading place, while history is ready", () => {
  const input = {
    throughEntryId: "saved",
    history: { loading: false, error: null },
    requestedPage: false,
    feed: [{ id: "new" }],
  };
  expect(reloadPageEntry(input)).toBe("saved");
  expect(reloadPageEntry({ ...input, requestedPage: true })).toBeUndefined();
  expect(reloadPageEntry({ ...input, syncing: true })).toBeUndefined();
  expect(reloadPageEntry({ ...input, history: { loading: true, error: null } })).toBeUndefined();
  expect(reloadPageEntry({ ...input, feed: [{ id: "saved" }] })).toBeUndefined();
});
