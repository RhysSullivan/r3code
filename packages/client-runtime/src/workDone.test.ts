import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkDoneEntry } from "@t3tools/contracts/workDoneEntry";
import { describe, expect, it } from "vite-plus/test";

import { collectWorkDone, type FeedPage, keepShown } from "./workDone.ts";

const entry = (id: string, minute: number): WorkDoneEntry => {
  const at = `2026-12-28T20:${String(minute).padStart(2, "0")}:00.000Z`;
  return {
    id,
    threadId: ThreadId.make("captain"),
    items: [],
    createdAt: at,
    updatedAt: at,
  };
};
const source = (key: string) => ({ key, project: key });
/** Pages of two, by project; a missing one is still on its way. */
const reader = (projects: Readonly<Record<string, ReadonlyArray<WorkDoneEntry> | undefined>>) => {
  const read: string[] = [];
  const readPage = (key: string, before: string | undefined): FeedPage | undefined => {
    read.push(`${key}:${before ?? ""}`);
    const all = projects[key];
    if (all === undefined) return undefined;
    const start = before === undefined ? 0 : Number(before);
    const next = start + 2;
    return {
      entries: all.slice(start, next),
      ...(next < all.length ? { next: String(next) } : {}),
    };
  };
  return { read, readPage };
};
const keysOf = ({ items }: { readonly items: ReadonlyArray<{ readonly key: string }> }) =>
  items.map(({ key }) => key);

describe("collectWorkDone", () => {
  it("merges projects by time and never shows an entry a newer unread one belongs above", () => {
    const { read, readPage } = reader({
      busy: [entry("w4", 50), entry("w3", 40), entry("w2", 30), entry("w1", 20)],
      quiet: [entry("w1", 10)],
    });
    const first = collectWorkDone([source("busy"), source("quiet")], 2, readPage);
    expect(keysOf(first)).toEqual(["busy:w4", "busy:w3"]);
    expect(first.hasMore).toBe(true);
    // One page of each was enough.
    expect(read).toEqual(["busy:", "quiet:"]);

    const all = collectWorkDone([source("busy"), source("quiet")], 10, readPage);
    expect(keysOf(all)).toEqual(["busy:w4", "busy:w3", "busy:w2", "busy:w1", "quiet:w1"]);
    expect(all).toMatchObject({ hasMore: false, isLoading: false });
  });

  it("shows the others while one project cannot be read, and keeps what it showed", () => {
    const known = collectWorkDone(
      [source("a"), source("b")],
      10,
      reader({ a: [entry("w1", 10)], b: [entry("w1", 20)] }).readPage,
    );
    const away = collectWorkDone(
      [source("a"), source("b")],
      10,
      reader({ a: [entry("w2", 30), entry("w1", 10)], b: undefined }).readPage,
    );
    expect(away.isLoading).toBe(true);
    expect(keysOf(away)).toEqual(["a:w2", "a:w1"]);
    expect(keepShown(away, known.items).map(({ key }) => key)).toEqual(["a:w2", "b:w1", "a:w1"]);
    // What the user settled in a project that can be read goes, whoever else is away.
    const settled = collectWorkDone(
      [source("a"), source("b")],
      10,
      reader({ a: [], b: undefined }).readPage,
    );
    expect(keepShown(settled, known.items).map(({ key }) => key)).toEqual(["b:w1"]);
  });
});
