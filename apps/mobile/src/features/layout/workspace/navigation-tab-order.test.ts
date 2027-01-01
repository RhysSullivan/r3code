import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  HOME_PAGES,
  launchNavigationTab,
  enabledNavigationTabs,
  resolveNavigationTabOrder,
  resolveHiddenNavigationTabs,
  visibleNavigationTabs,
  workspaceLaunchThread,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("keeps the other shared entry available when its remembered holder is hidden", () => {
    const hidden = effectiveHiddenNavigationTabs(
      ["usage", "pullRequests"],
      "threads",
      "pullRequests",
    );
    expect(enabledNavigationTabs(undefined, hidden)).toEqual([...HOME_PAGES, "issues"]);
    const activeHidden = effectiveHiddenNavigationTabs(["issues"], "issues", "issues");
    expect(enabledNavigationTabs(undefined, activeHidden)).toEqual([
      ...HOME_PAGES,
      "pullRequests",
      "usage",
    ]);
    expect(
      enabledNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["issues", "pullRequests"], "threads", "issues"),
      ),
    ).toEqual([...HOME_PAGES, "usage"]);
    expect(
      enabledNavigationTabs(undefined, effectiveHiddenNavigationTabs([], "threads", "issues")),
    ).toEqual([...HOME_PAGES, "issues", "usage"]);
  });
});

it("gives the bar to the pages of Home on personal devices, also with an order saved before them", () => {
  const saved = ["bots", "inbox", "threads", "usage"];
  expect(resolveNavigationTabOrder(saved)).toEqual([
    "projects",
    "notifications",
    "threads",
    "groupChats",
    "usage",
    "pullRequests",
    "issues",
  ]);
  expect(resolveHiddenNavigationTabs(["bots", "inbox", "usage"])).toEqual(["usage"]);
  const hidden = effectiveHiddenNavigationTabs([], "threads", undefined, true);
  expect(visibleNavigationTabs(saved, hidden)).toEqual([...HOME_PAGES]);
  expect(enabledNavigationTabs(saved, hidden).slice(4)).toEqual(["usage"]);
});

it("opens on the section it was left on, unless that one is hidden by now", () => {
  expect(launchNavigationTab({})).toBe("projects");
  expect(launchNavigationTab({ navigationTab: "notifications" })).toBe("notifications");
  expect(launchNavigationTab({ navigationTab: "inbox" })).toBe("projects");
  expect(
    launchNavigationTab({ navigationTab: "groupChats", hiddenNavigationTabs: ["groupChats"] }),
  ).toBe("projects");
  const threads = { environmentId: "machine", threadId: "chat" };
  const workspaceSelections = { threads };
  // The last chat comes back beside a page of Home, not beside Usage.
  expect(workspaceLaunchThread({ workspaceSelections, navigationTab: "groupChats" })).toBe(threads);
  expect(workspaceLaunchThread({ workspaceSelections, navigationTab: "usage" })).toBeUndefined();
});
