import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  readTimelinePosition,
  recentTimelinePositions,
  rememberTimelinePosition,
  restoreTimelinePositions,
} from "../components/chat/timelineScrollAnchoring";
import { restoreReturnPlace, saveReturnPlace } from "./returnPlace";
import { SIDEBAR_SCROLL_KEY } from "./sidebarScroll";

const storage = (items: Record<string, string> = {}) => {
  const map = new Map(Object.entries(items));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
};
const page = (hash: string, localStorage = storage(), sessionStorage = storage()) => {
  const location = { hash, href: `t3code://app/${hash}` };
  return {
    location,
    localStorage,
    sessionStorage,
    history: {
      state: null,
      replaceState: (_: unknown, __: string, to: string) => void (location.hash = to),
    },
  };
};
const POSITION = { rowId: "row-7", offsetWithinRow: 12, scrollOffset: 900, atEnd: false };

describe("returnPlace", () => {
  let count = 0;
  let thread = "";
  beforeEach(() => {
    thread = `env:thread-${++count}`;
  });

  it("brings the chat, its position and the sidebar back after the app was replaced", () => {
    const before = page("#/env/thread", storage(), storage({ [SIDEBAR_SCROLL_KEY]: "place" }));
    rememberTimelinePosition(thread, POSITION, false);
    saveReturnPlace(before, 1_000, true);
    // The new app has the same storage, but no memory and no session.
    const saved = recentTimelinePositions().find((position) => position.threadKey === thread);
    expect(saved).toEqual({ threadKey: thread, ...POSITION });
    const after = page("", before.localStorage);
    restoreReturnPlace(after, 5_000, true);
    expect(after.location.hash).toBe("#/env/thread");
    expect(after.sessionStorage.getItem(SIDEBAR_SCROLL_KEY)).toBe("place");
    expect(readTimelinePosition(thread)).toMatchObject(POSITION);
  });

  it("keeps a position that this page already has", () => {
    rememberTimelinePosition(thread, POSITION, false);
    restoreTimelinePositions([{ threadKey: thread, ...POSITION, scrollOffset: 1 }]);
    expect(readTimelinePosition(thread)?.scrollOffset).toBe(900);
  });

  it("starts as always when the app is opened later, or by a link", () => {
    const late = page("#/env/thread");
    saveReturnPlace(late, 1_000, true);
    const opened = page("#/", late.localStorage);
    restoreReturnPlace(opened, 1_000 + 3 * 60_000, true);
    expect(opened.location.hash).toBe("#/");

    saveReturnPlace(late, 1_000, true);
    const linked = page("#/env/other", late.localStorage);
    restoreReturnPlace(linked, 2_000, true);
    expect(linked.location.hash).toBe("#/env/other");
  });

  it("goes there once", () => {
    const before = page("#/env/thread");
    saveReturnPlace(before, 1_000, true);
    restoreReturnPlace(page("", before.localStorage), 2_000, true);
    const again = page("", before.localStorage);
    restoreReturnPlace(again, 3_000, true);
    expect(again.location.hash).toBe("");
  });

  it("keeps the place of each web tab to itself, and never an address with a secret", () => {
    const tab = page("#token=secret");
    rememberTimelinePosition(thread, POSITION, false);
    saveReturnPlace(tab, 1_000, false);
    expect(tab.localStorage.getItem("t3code:return-place:v1")).toBeNull();
    expect(tab.sessionStorage.getItem("t3code:return-place:v1")).not.toContain("secret");
    const reloaded = page("", tab.localStorage, tab.sessionStorage);
    restoreReturnPlace(reloaded, 2_000, false);
    expect(reloaded.location.hash).toBe("");
    expect(tab.sessionStorage.getItem("t3code:return-place:v1")).toBeNull();

    const app = page("#/pair?code=secret#token=secret");
    saveReturnPlace(app, 1_000, true);
    expect(app.localStorage.getItem("t3code:return-place:v1")).not.toContain("secret");
  });

  it("ignores what it cannot read", () => {
    const broken = page("", storage({ "t3code:return-place:v1": "{" }));
    restoreReturnPlace(broken, 1_000, true);
    expect(broken.location.hash).toBe("");
  });
});
