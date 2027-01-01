import { describe, expect, it } from "vite-plus/test";

import {
  lowerSectionRows,
  type SectionItem,
  sectionTitleKey,
  withSections,
} from "./homeSectionItems.ts";
import {
  createSectionPlaces,
  type SectionListLayout,
  type SectionPlaces,
  sectionPlaces,
  sectionPlacesIn,
  SECTIONS_AT_THE_TOP,
} from "./homeSectionPlaces.ts";
import { withFoldedHomeSection } from "./homeSections.ts";

// A list 660 high, of which bars cover 100 at the top and 60 at the bottom.
const placesOf = (
  notifications: number | null,
  threads: number,
  groupChats: number | null,
  newest = notifications === null ? null : { at: notifications + 40, height: 84 },
  bottom = 600,
) => sectionPlaces({ top: 100, bottom, titles: { notifications, threads, groupChats }, newest });

describe("the sections of the sidebar below the projects", () => {
  it("come in the desktop's order, each under its title unless it is folded", () => {
    const row = (key: string) => ({ key, type: "row" });
    const keysOf = (input: Partial<Parameters<typeof withSections<{ key: string }>>[0]>) =>
      withSections<{ key: string }>({
        notifications: [row("n")],
        threads: [{ key: "t1" }, { key: "t2" }],
        groupChats: [row("g")],
        folded: [],
        ...input,
      }).map((item: SectionItem | { key: string }) => item.key);
    expect(keysOf({})).toEqual([
      "title:notifications",
      "notifications:n",
      "title:threads",
      "t1",
      "t2",
      "title:groupChats",
      "groupChats:g",
    ]);
    expect(keysOf({ folded: ["threads", "groupChats"] })).toEqual([
      "title:notifications",
      "notifications:n",
      "title:threads",
      "title:groupChats",
    ]);
    // Without a group chat there is no title for them, and without a thread Threads says so.
    expect(keysOf({ notifications: null, threads: [], groupChats: null })).toEqual([
      "title:threads",
      "no-threads",
    ]);
  });

  it("keep their titles at the lower edge until the titles themselves are there", () => {
    expect(placesOf(700, 1500, 2000).below).toEqual(["notifications", "threads", "groupChats"]);
    // Group chats take the edge, and each other title stays right above the next.
    expect(placesOf(481, 1500, 2000).below).toEqual(["notifications", "threads", "groupChats"]);
    expect(placesOf(480, 1500, 2000).below).toEqual(["threads", "groupChats"]);
    expect(placesOf(-900, 521, 2000).below).toEqual(["threads", "groupChats"]);
    expect(placesOf(-900, 520, 2000).below).toEqual(["groupChats"]);
    expect(placesOf(-900, 300, 560).below).toEqual([]);
    expect(placesOf(null, 2000, null).below).toEqual(["threads"]);
  });

  it("keep only the title of Threads where three would leave little of a low list", () => {
    expect(placesOf(700, 1500, 2000, null, 500).below).toEqual(["threads"]);
    expect(placesOf(700, 2000, null, null, 500).below).toEqual(["notifications", "threads"]);
    // Two are enough room again once the notifications are in sight themselves.
    expect(placesOf(200, 1500, 2000, null, 500).below).toEqual(["threads", "groupChats"]);
  });

  it("know which one the user is in", () => {
    expect(placesOf(300, 1500, 2000).inSight).toBeNull();
    expect(placesOf(100, 1500, 2000).inSight).toBe("notifications");
    expect(placesOf(-900, 200, 2000).inSight).toBe("threads");
    expect(placesOf(-900, -300, 100).inSight).toBe("groupChats");
  });

  it("load more as their end comes near, but not above what the user is in", () => {
    expect(placesOf(100, 1500, 2000).nearEndOf).toEqual([]);
    expect(placesOf(-900, 900, 1500).nearEndOf).toEqual(["notifications"]);
    expect(placesOf(-900, 300, 900).nearEndOf).toEqual(["notifications", "threads"]);
    expect(placesOf(-900, 200, 900).nearEndOf).toEqual(["threads"]);
    expect(placesOf(-900, -300, 100).nearEndOf).toEqual([]);
    // The last one ends the list, which loads more of it by itself.
    expect(placesOf(-900, 900, null).nearEndOf).toEqual(["notifications"]);
  });

  it("count the newest notification as seen only with most of it clear of the bars", () => {
    const showsNewest = (notifications: number) => placesOf(notifications, 1500, 2000).showsNewest;
    expect(showsNewest(100)).toBe(true);
    // Behind the titles at the lower edge.
    expect(showsNewest(440)).toBe(false);
    expect(showsNewest(30)).toBe(true);
    expect(showsNewest(0)).toBe(false);
    // Not laid out yet.
    expect(placesOf(100, 1500, 2000, { at: 140, height: 0 }).showsNewest).toBe(false);
  });

  it("have a title only once there is something to say", () => {
    const row = { key: "r", type: "row" };
    const rowsOf = (notifications: object, chats: ReadonlyArray<typeof row> = []) =>
      lowerSectionRows({
        notifications: { rows: [], hasProjects: false, putAway: null, ...notifications },
        groupChats: { rows: chats },
      });
    expect(rowsOf({})).toEqual({ notifications: null, groupChats: null });
    expect(rowsOf({ hasProjects: true }).notifications).toEqual([]);
    expect(rowsOf({ putAway: {} }).notifications).toEqual([]);
    expect(rowsOf({ rows: [row] }, [row])).toEqual({ notifications: [row], groupChats: [row] });
  });

  it("stay in their order when one is folded away or shown again", () => {
    expect(withFoldedHomeSection(["threads"], "projects", true)).toEqual(["projects", "threads"]);
    expect(withFoldedHomeSection(["projects", "threads"], "projects", false)).toEqual(["threads"]);
    expect(withFoldedHomeSection(["threads"], "threads", true)).toEqual(["threads"]);
  });

  it("are found in a list by where it has their titles and its newest notification", () => {
    const items = [
      { type: "section-title", key: sectionTitleKey("notifications"), at: 200, height: 40 },
      { type: "section-row", key: "notifications:n", at: 240, height: 84 },
      { type: "section-title", key: sectionTitleKey("threads"), at: 324, height: 40 },
    ];
    const layoutOf = (listed: typeof items): SectionListLayout => {
      const find = (key: string) => listed.find((item) => item.key === key);
      return {
        height: 660,
        topOf: (key) => find(key)?.at ?? null,
        heightOf: (key) => find(key)?.height ?? null,
      };
    };
    const insets = { top: 100, bottom: 60 };
    expect(sectionPlacesIn(layoutOf(items), insets, "n")).toEqual(placesOf(200, 324, null));
    // What waits stands above it, and the one that came last is out of sight.
    const pushed = [
      items[0]!,
      { type: "section-row", key: "notifications:waits", at: 240, height: 84 },
      { ...items[1]!, at: 640 },
      { ...items[2]!, at: 724 },
    ];
    expect(sectionPlacesIn(layoutOf(pushed), insets, "n")?.showsNewest).toBe(false);
    expect(sectionPlacesIn(layoutOf(pushed), insets, "waits")?.showsNewest).toBe(true);
    // Folded away, so the title below is no notification.
    const folded = items.filter(({ type }) => type === "section-title");
    expect(sectionPlacesIn(layoutOf(folded), insets, "n")?.showsNewest).toBe(false);
    expect(sectionPlacesIn(layoutOf([]), insets, "n")).toBeNull();
  });

  it("tell a list only what changed since they were last seen, and always what to load", () => {
    const seen = createSectionPlaces();
    const told: string[] = [];
    const move = (next: SectionPlaces) =>
      seen.move(next, {
        onChange: ({ inSight }) => told.push(`change ${inSight}`),
        onShowsNewest: (shows) => told.push(`newest ${shows}`),
        onMoved: () => told.push("moved"),
        onNearEnd: (section) => told.push(`load ${section}`),
      });
    move({ ...SECTIONS_AT_THE_TOP });
    expect(told.splice(0)).toEqual(["moved"]);
    const inNotifications: SectionPlaces = {
      below: ["threads"],
      inSight: "notifications",
      nearEndOf: ["notifications"],
      showsNewest: true,
    };
    move(inNotifications);
    expect(told.splice(0)).toEqual([
      "change notifications",
      "newest true",
      "moved",
      "load notifications",
    ]);
    expect(seen.read()).toBe(inNotifications);
    move({ ...inNotifications });
    expect(told).toEqual(["moved", "load notifications"]);
  });
});
