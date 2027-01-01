import { expect, it } from "vite-plus/test";

import { messagesInFront } from "./messagesInFront.ts";

it("names the messages between the top bar and the composer", () => {
  const row = (index: number, key: string, y: number, height: number) => ({
    index,
    key,
    y,
    height,
  });
  const rows = [
    row(0, "above", -500, 540),
    row(1, "under the top bar by a little", 60, 200),
    row(2, "in view", 260, 300),
    row(3, "mostly behind the composer", 560, 600),
    // UIKit has recycled the last cell since this event.
    row(4, "not on the screen", 0, 700),
  ];
  const read = (index: number) => ({
    type: "message",
    id: index === 4 ? "replaced" : rows[index]!.key,
  });
  expect(messagesInFront({ rows, top: 100, bottom: 700 }, read)).toEqual([
    "under the top bar by a little",
    "in view",
  ]);
  // The keyboard brings the composer up.
  expect(messagesInFront({ rows, top: 100, bottom: 400 }, read)).toEqual([
    "under the top bar by a little",
  ]);
  // Longer than the screen, it counts once it fills half of it.
  expect(
    messagesInFront({ rows: [row(0, "long", -900, 1400)], top: 100, bottom: 700 }, () => ({
      id: "long",
      type: "message",
    })),
  ).toEqual(["long"]);
});
