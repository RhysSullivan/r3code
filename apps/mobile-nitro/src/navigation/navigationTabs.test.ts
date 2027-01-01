import { describe, expect, it } from "@effect/vitest";
import { HOME_SECTIONS } from "@t3tools/client-runtime/home-sections";

import {
  enabledNavigationTabs,
  launchNavigationTab,
  moveNavigationTab,
  overflowNavigationTabs,
  resolveHiddenNavigationTabs,
  resolveNavigationTabOrder,
  toggleNavigationTabVisibility,
  visibleNavigationTabs,
} from "./navigationTabs.ts";

describe("navigationTabs", () => {
  it("gives the bar to the pages of Home, and Usage the first place in Settings", () => {
    expect(visibleNavigationTabs()).toEqual([...HOME_SECTIONS]);
    expect(overflowNavigationTabs()).toEqual(["usage"]);
  });

  it("puts the pages first in an order that was saved before them", () => {
    expect(resolveNavigationTabOrder(["threads", "pullRequests", "usage", "issues"])).toEqual([
      "projects",
      "notifications",
      "threads",
      "groupChats",
      "usage",
    ]);
  });

  it("keeps the order the user gave the pages", () => {
    const order = moveNavigationTab(undefined, "usage", 1);
    expect(order).toEqual(["projects", "usage", "notifications", "threads", "groupChats"]);
    expect(resolveNavigationTabOrder(["unknown", ...order, "usage"])).toEqual(order);
    expect(overflowNavigationTabs(order)).toEqual(["groupChats"]);
  });

  it("shows the next one in the bar when one is hidden", () => {
    const hidden = toggleNavigationTabVisibility([], "groupChats");
    expect(resolveHiddenNavigationTabs(["bots", ...hidden])).toEqual(["groupChats"]);
    expect(visibleNavigationTabs(undefined, hidden)).toEqual([
      "projects",
      "notifications",
      "threads",
      "usage",
    ]);
    expect(
      enabledNavigationTabs(undefined, toggleNavigationTabVisibility(hidden, "groupChats")),
    ).toEqual(resolveNavigationTabOrder());
  });

  it("opens on the tab the app was left on, unless that one is gone from the bar", () => {
    const visible = visibleNavigationTabs();
    expect(launchNavigationTab(visible, undefined)).toBe("projects");
    expect(launchNavigationTab(visible, "notifications")).toBe("notifications");
    expect(launchNavigationTab(visible, "usage")).toBe("projects");
    expect(launchNavigationTab([], "threads")).toBeNull();
  });
});
