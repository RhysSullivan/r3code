import { describe, expect, it } from "@effect/vitest";

import { captureReloadPage, parseReloadPage } from "./reloadPage.logic.ts";

const position = { rowId: "row-1", offsetWithinRow: 12 };
const thread = { environmentId: "env-1", threadId: "thread-1" };

describe("the page that an update brings back", () => {
  it("keeps a chat with the reader's place, and nothing else of its route", () => {
    const page = captureReloadPage(
      { tab: "Chats", name: "Thread", params: { ...thread, title: "Secret" }, depth: 2 },
      (environmentId, threadId) =>
        environmentId === "env-1" && threadId === "thread-1" ? position : undefined,
    );
    expect(page).toEqual({ name: "Thread", ...thread, position });
    expect(parseReloadPage(JSON.parse(JSON.stringify(page)))).toEqual(page);
  });

  it("keeps the tab and plain settings pages, but no page that may hold typed text", () => {
    const open = (tab: string, name: string, depth: number) =>
      captureReloadPage({ tab, name, params: {}, depth }, () => undefined);
    expect(open("UsageTab", "Usage", 1)).toEqual({ name: "Tab", tab: "UsageTab" });
    expect(open("SettingsTab", "About", 2)).toEqual({ name: "Settings", screen: "About" });
    expect(open("SettingsTab", "AddEnvironment", 2)).toBeUndefined();
    expect(open("Chats", "NewChat", 2)).toBeUndefined();
  });

  it("opens nothing for a page it doesn't know", () => {
    expect(parseReloadPage({ name: "Tab", tab: "constructor" })).toBeUndefined();
    expect(
      parseReloadPage({ name: "Thread", environmentId: "../x", threadId: "t" }),
    ).toBeUndefined();
  });
});
