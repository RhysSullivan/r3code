import { expect, it } from "vite-plus/test";

import { messagesInFront } from "@t3tools/client-runtime/thread-viewport";

it("finds what a phone shows between its header and composer", () => {
  const rows = [
    { type: "message", id: "question from last night", size: 80 },
    ...Array.from({ length: 6 }, (_, n) => ({ type: "message", id: `later ${n}`, size: 300 })),
    { type: "activity-group", id: "work", size: 40 },
    { type: "sent-message", id: "row", itemId: "newest", size: 120 },
  ];
  const tops = rows.map((_, index) =>
    rows.slice(0, index).reduce((sum, { size }) => sum + size, 0),
  );
  const inFront = (scroll: number, start: number, end: number) =>
    messagesInFront(
      {
        data: rows,
        start,
        end,
        scroll,
        scrollLength: 800,
        positionAtIndex: (index: number) => tops[index]!,
        sizeAtIndex: (index: number) => rows[index]!.size,
      },
      { header: 100, top: 100, bottom: 150 },
    );
  // At the end, as the chat opens: the last rows rest above the composer.
  expect(inFront(100 + 2_040 + 150 - 800, 4, 8)).toEqual(["later 5", "newest"]);
  expect(inFront(0, 0, 2)).toEqual(["question from last night", "later 0", "later 1"]);
  // Under the composer, it is not in view.
  expect(inFront(-600, 0, 0)).toEqual([]);
});
