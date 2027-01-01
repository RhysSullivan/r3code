import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { type MessageOpening, messageOpeningOf, openingFromRow } from "../messageOpenings.ts";
import { packOpenings, unpackOpenings } from "./messageOpeningCache.ts";
import { createMessageOpeningKeeper } from "./messageOpeningKeeper.ts";

const environmentId = EnvironmentId.make("environment-1");
const openingOf = (threadId: ThreadId, messageId: string): MessageOpening =>
  openingFromRow(threadId, {
    messageId: MessageId.make(messageId),
    text: messageId,
    at: "2026-12-29T12:00:00.000Z",
  });

let chats = 0;
/** A chat on a server that answers what it has, unless told to fail. */
function chat(stored: ReadonlyArray<string> = []) {
  const threadRef = { environmentId, threadId: ThreadId.make(`chat-${(chats += 1)}`) };
  const has = (ids: ReadonlyArray<string>) =>
    ids.map((id) => [id, openingOf(threadRef.threadId, id)] as const);
  const server = { absent: new Set<string>(), fails: 0, reads: [] as string[][] };
  const saved: string[][] = [];
  const waits: number[] = [];
  const keep = createMessageOpeningKeeper({
    read: async (_ref, ids) => {
      server.reads.push([...ids]);
      if (server.fails > 0) {
        server.fails -= 1;
        return null;
      }
      // It answers for a few at a time.
      const asked = ids.slice(0, 2);
      return {
        openings: has(asked.filter((id) => !server.absent.has(id))),
        absent: asked.filter((id) => server.absent.has(id)),
        answered: true,
      };
    },
    load: async () => has(stored),
    save: (_ref, openings) => saved.push(openings.map(([id]) => id)),
    wait: async (ms) => void waits.push(ms),
  });
  return {
    server,
    saved,
    waits,
    show: (ids: ReadonlyArray<string> | null, list = "activity") =>
      keep(list, ids && ids.map((messageId) => ({ threadRef, messageId }))),
    ready: (ids: ReadonlyArray<string>) =>
      ids.filter((id) => messageOpeningOf(threadRef, id) !== undefined),
  };
}

describe("createMessageOpeningKeeper", () => {
  it("reads each listed message once, and only what is new later", async () => {
    const { show, ready, server, saved } = chat();
    show(["b", "a"]);
    show(["b", "a"]);
    await vi.waitFor(() => expect(ready(["a", "b"])).toEqual(["a", "b"]));
    show(["c", "b", "a"]);
    await vi.waitFor(() => expect(ready(["c"])).toEqual(["c"]));
    expect(server.reads).toEqual([["b", "a"], ["c"]]);
    expect(saved.at(-1)).toEqual(["c", "b", "a"]);
  });

  it("goes on where one answer does not cover all of them", async () => {
    const { show, ready, server } = chat();
    show(["e", "d", "c", "b", "a"]);
    await vi.waitFor(() => expect(ready(["a", "b", "c", "d", "e"])).toHaveLength(5));
    expect(server.reads.map((ids) => ids.length)).toEqual([5, 3, 1]);
  });

  it("has what an earlier session kept without asking the server", async () => {
    const { show, ready, server } = chat(["a", "old"]);
    show(["a"]);
    await vi.waitFor(() => expect(ready(["a", "old"])).toEqual(["a"]));
    expect(server.reads).toEqual([]);
  });

  it("lets go of what leaves the list, but not of a list that only closes", async () => {
    const { show, ready, saved } = chat();
    show(["b", "a"]);
    await vi.waitFor(() => expect(ready(["a", "b"])).toEqual(["a", "b"]));
    show(null);
    expect(ready(["a", "b"])).toEqual(["a", "b"]);
    show(["b"]);
    expect(ready(["a", "b"])).toEqual(["b"]);
    await vi.waitFor(() => expect(saved.at(-1)).toEqual(["b"]));
    show([]);
    await vi.waitFor(() => expect(saved.at(-1)).toEqual([]));
  });

  it("asks a server that does not answer less and less often, and not for what it lacks", async () => {
    const { show, ready, server, waits } = chat();
    server.fails = 2;
    server.absent.add("gone");
    show(["gone", "a"]);
    await vi.waitFor(() => expect(ready(["a"])).toEqual(["a"]));
    expect(waits).toEqual([400, 5_000, 30_000]);
    show(["gone", "a"]);
    await Promise.resolve();
    expect(server.reads).toHaveLength(3);
  });

  it("gives up on a server that stays away until the list changes", async () => {
    const { show, ready, server } = chat();
    server.fails = 4;
    show(["a"]);
    await vi.waitFor(() => expect(server.reads).toHaveLength(4));
    await Promise.resolve();
    expect(ready(["a"])).toEqual([]);
    show(["b", "a"]);
    await vi.waitFor(() => expect(ready(["a", "b"])).toEqual(["a", "b"]));
  });
});

describe("packOpenings", () => {
  it("keeps a row once that several messages share", () => {
    const threadId = ThreadId.make("chat");
    const [a, b, c] = ["a", "b", "c"].map((id) => openingOf(threadId, id).rows[0]!) as [
      MessageOpening["rows"][number],
      MessageOpening["rows"][number],
      MessageOpening["rows"][number],
    ];
    const openings = [
      ["c", { rows: [a, b, c] }],
      ["b", { rows: [a, b] }],
    ] as const;
    const packed = packOpenings(openings);
    expect(packed.rows).toHaveLength(3);
    expect(unpackOpenings(packed)).toEqual(openings);
  });
});
