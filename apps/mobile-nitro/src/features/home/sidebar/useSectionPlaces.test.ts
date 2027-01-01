import { sectionPlacesIn } from "@t3tools/client-runtime/home-section-places";
import { describe, expect, it } from "vite-plus/test";

import { rowAtTop } from "../useHomePlace.ts";
import { layoutInSight } from "./useSectionPlaces.ts";

// Projects in one row, two notifications, three threads and a group chat, each below its title.
const ROWS = [
  "title:projects",
  "projects:projects",
  "title:notifications",
  "notifications:a",
  "notifications:b",
  "title:threads",
  "thread-1",
  "thread-2",
  "thread-3",
  "title:groupChats",
  "groupChats:g",
];
const HEIGHTS = [40, 500, 40, 80, 80, 40, 60, 60, 60, 40, 60];
const rows = ROWS.map((key, index) => ({
  key,
  index,
  y: HEIGHTS.slice(0, index).reduce((sum, height) => sum + height, 0),
  height: HEIGHTS[index] ?? 0,
}));

/** What the list reports with `top` at its upper edge: only rows that are in sight. */
const seenFrom = (top: number, height = 600) => ({
  top,
  bottom: top + height,
  rows: rows.filter((row) => row.y < top + height && row.y + row.height > top),
});
const placesFrom = (top: number, keys: ReadonlyArray<string> = ROWS, newest = "a") =>
  sectionPlacesIn(
    layoutInSight(seenFrom(top), (key) => keys.indexOf(key)),
    { top: 0, bottom: 48 },
    newest,
  );

describe("the sections in the sidebar", () => {
  it("keeps the titles further down at the lower edge", () => {
    expect(placesFrom(0)?.below).toEqual(["notifications", "threads", "groupChats"]);
  });

  it("lets a title go to its place in the list once there is room for it", () => {
    expect(placesFrom(120)?.below).toEqual(["threads", "groupChats"]);
    expect(placesFrom(rows[9]?.y ?? 0)?.below).toEqual([]);
  });

  it("has nothing at the lower edge for a section without a title", () => {
    const places = placesFrom(0, ROWS.slice(0, 9));
    expect(places?.below).toEqual(["notifications", "threads"]);
  });

  it("says when the newest notification is in front of the user", () => {
    expect(placesFrom(0)?.showsNewest).toBe(false);
    expect(placesFrom(540)?.showsNewest).toBe(true);
    // Also where what waits above it has gone out of sight.
    expect(placesFrom(rows[4]!.y, ROWS, "b")?.showsNewest).toBe(true);
  });
});

describe("the row at the top of a list", () => {
  it("is the first one in sight, with how far the user has gone past where it begins", () => {
    expect(rowAtTop(seenFrom(595))).toEqual({ key: "notifications:a", by: 15 });
  });

  it("is none while the list is pulled down past its first row", () => {
    expect(rowAtTop(seenFrom(-20))).toBeNull();
  });
});
