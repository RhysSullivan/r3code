import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { isInFront, watchSeenMessages } from "./seenMessages.ts";

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

const setUp = () => {
  let inFront: ReadonlyArray<string> = [];
  const seen: Array<string> = [];
  const watch = watchSeenMessages({
    inFront: () => inFront,
    onSeen: (ids) => seen.push(...ids),
  });
  return {
    seen,
    /** The user does something, which brings these on screen. */
    open: (...ids: ReadonlyArray<string>) => {
      inFront = ids;
      watch.onInput();
    },
    /** They come by themselves. */
    comeIn: (...ids: ReadonlyArray<string>) => {
      inFront = ids;
    },
    touch: watch.onInput,
  };
};

it("sees nothing further up in chats the user only switches through", () => {
  const { open, seen } = setUp();
  for (const chat of ["captain", "harbor", "evergreen", "captain"]) {
    open(`${chat}: newest`);
    vi.advanceTimersByTime(1_500);
  }
  expect(seen).toEqual([]);
  vi.advanceTimersByTime(2_000);
  expect(seen).toEqual(["captain: newest"]);
  open("captain: question from last night");
  vi.advanceTimersByTime(3_000);
  expect(seen).toEqual(["captain: newest", "captain: question from last night"]);
});

it("takes a chat that was left open for nobody looking, until they are back", () => {
  const { open, comeIn, touch, seen } = setUp();
  open("old");
  vi.advanceTimersByTime(60_000);
  comeIn("old", "question");
  vi.advanceTimersByTime(10 * 60_000);
  expect(seen).toEqual(["old"]);
  touch();
  vi.advanceTimersByTime(3_000);
  expect(seen.slice(1).toSorted()).toEqual(["old", "question"]);
});

it("needs half of a message in view, or half a screen of a long one", () => {
  const view = { top: 0, bottom: 800 };
  expect(isInFront({ top: 700, bottom: 850 }, view)).toBe(true);
  expect(isInFront({ top: 760, bottom: 900 }, view)).toBe(false);
  expect(isInFront({ top: -5_000, bottom: 450 }, view)).toBe(true);
  expect(isInFront({ top: -5_000, bottom: 200 }, view)).toBe(false);
  expect(isInFront({ top: -900, bottom: -100 }, view)).toBe(false);
});
