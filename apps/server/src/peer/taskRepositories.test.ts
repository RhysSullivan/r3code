import { describe, expect, it } from "@effect/vitest";

import { repositoriesOfTask } from "./taskRepositories.ts";

const about = (text: string, named: ReadonlyArray<string> = []) =>
  repositoriesOfTask({
    text,
    named,
    root: "/home/me/projects",
    here: ["app", "bridge", "evergreen-shop", "t3code"],
    there: ["app"],
  });

const missing = (...args: Parameters<typeof about>) => about(...args).missing;

describe("repositoriesOfTask", () => {
  it.each([
    ["Fix the login in ~/projects/evergreen-shop.", ["evergreen-shop"]],
    ["Work in /home/me/projects/bridge/src", ["bridge"]],
    ["Your rift: ~/projects/.rifts/t3code/fix-1", ["t3code"]],
    ["Review evergreen-shop, then T3Code.", ["evergreen-shop", "t3code"]],
    ["Read `bridge` first", ["bridge"]],
    ["Fix the login in bridge/src/auth.ts", ["bridge"]],
    ["the repository bridge needs a test", ["bridge"]],
  ])("%s", (text, expected) => {
    expect(missing(text)).toEqual(expected);
  });

  it.each([
    // A word of ordinary English, other names, and what is there.
    "Bridge the gap, then bridge the results over.",
    "Look at evergreen-shop-demo and my-t3code",
    "Work in ~/projects/app",
    "Find out what a printer costs.",
    // A folder of the repository that the task is about.
    "In the repository app, review `bridge` and bridge/src/auth.ts",
  ])("nothing in: %s", (text) => {
    expect(missing(text)).toEqual([]);
  });

  it("counts a repository the call names, also one that is on neither side", () => {
    expect(missing("Do it.", ["./app", "bridge/", "gone"])).toEqual(["bridge", "gone"]);
  });

  it("tells which of them are there too", () => {
    expect(about("Fix the login in app/src and in evergreen-shop")).toEqual({
      missing: ["evergreen-shop"],
      there: ["app"],
    });
    expect(about("Find out what a printer costs.").there).toEqual([]);
  });
});
