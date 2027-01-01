import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Responsibility } from "@t3tools/contracts/responsibility";
import { describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "./environment/scoped.ts";
import type { ResponsibilityPlace } from "./responsibilities.ts";
import {
  createResponsibilityOpener,
  createVisits,
  type LoadedResponsibilities,
  loadedResponsibilities,
  responsibilityMessages,
  responsibilitySubagents,
  shownResponsibilities,
} from "./responsibilityList.ts";
import { finishThreadMessageJump, pendingJumpOf } from "./threadMessageJump.ts";

const server = EnvironmentId.make("server");
const laptop = EnvironmentId.make("laptop");
const thread = (threadId: string, environmentId = server) => ({
  environmentId,
  threadId: ThreadId.make(threadId),
});
const main = thread("main");
const entry = (id: string, fields: Partial<Responsibility> = {}) =>
  ({
    id,
    title: id,
    handlers: [],
    sources: [],
    updatedAt: "2026-12-28T20:30:00.000Z",
    ...fields,
  }) as unknown as Responsibility;

describe("what a project's list shows", () => {
  it("is what is open until the rest has loaded, and of another project only what is shared", () => {
    const open = [entry("a"), entry("b", { alsoIn: ["garden"] } as never)];
    const full = [...open, entry("closed")];
    expect(shownResponsibilities(open, null, null)).toBe(open);
    expect(shownResponsibilities(open, full, null)).toBe(full);
    expect(shownResponsibilities(open, full, new Set(["garden"]))).toEqual([open[1]]);
    expect(shownResponsibilities(null, full, null)).toEqual([]);
  });

  it("keeps the messages behind it ready, latest first", () => {
    const message = (id: string) =>
      ({ threadId: main.threadId, messageId: MessageId.make(id) }) as Responsibility["message"];
    expect(
      responsibilityMessages(
        [
          entry("old", { message: message("m1"), updatedAt: "2026-12-01" } as never),
          entry("none"),
          entry("new", { message: message("m2"), updatedAt: "2026-12-30" } as never),
        ],
        server,
      ),
    ).toEqual([
      { threadRef: main, messageId: "m2" },
      { threadRef: main, messageId: "m1" },
    ]);
  });

  it("names the threads on other machines for the connections to those", () => {
    const handled = entry("a", {
      handlers: [
        { type: "thread", ...thread("near") },
        { type: "thread", threadId: ThreadId.make("unplaced") },
      ],
      sources: [thread("far", laptop)],
    } as never);
    expect(responsibilitySubagents([handled], server)).toEqual([
      { childThreadId: "near" },
      { childThreadId: null, remoteChild: { ...thread("far", laptop), label: "" } },
    ]);
  });

  it("opens a thread here once the finished ones are known, and elsewhere where it is reached", () => {
    const load = (familyRead: LoadedResponsibilities["familyRead"], connected: boolean) =>
      loadedResponsibilities(
        {
          project: {
            name: "Home",
            slug: "home",
            copies: [{ environmentId: server, project: { slug: "home" } }],
            primary: { environmentId: server, project: { slug: "home" } },
          },
          chatRef: main,
          onlyIn: null,
          over: null,
        } as never,
        {
          entries: [],
          rows: [],
          now: 0 as never,
          shells: new Map([[scopedThreadKey(thread("gone")), null]]),
          familyRead,
          canEdit: true,
          isConnected: true,
          captainWorks: true,
          schedules: [
            { id: "own", threadId: main.threadId, threadMode: "existing_thread" },
            { id: "fresh", threadId: null, threadMode: "new_thread" },
          ] as never,
          ownConnection: () => ({ connected }),
          isLinked: () => true,
        },
      );
    const { isBusy, reach } = load("settled", false);
    expect(isBusy).toBe(true);
    expect(reach.canOpen(thread("gone"), "thread")).toBe(false);
    expect(reach.canOpen(thread("gone"), "message")).toBe(true);
    expect(load("loading" as never, false).reach.canOpen(thread("gone"), "thread")).toBe(true);
    expect(reach.canOpen(thread("far", laptop), "thread")).toBe(true);
    expect(reach.canOpen(thread("far", laptop), "message")).toBe(false);
    expect(load("settled", true).reach.canOpen(thread("far", laptop), "message")).toBe(true);
    expect(reach.scheduleThread("own" as never)).toBe("main");
    expect(reach.scheduleThread("fresh" as never)).toBeNull();
  });
});

describe("going where an entry leads", () => {
  const setup = () => {
    const arrivals: Array<() => void> = [];
    const reply = { close: vi.fn(), request: vi.fn(), cancel: vi.fn() };
    const openThread = vi.fn();
    const source = {
      project: { chatRef: main },
      targetOf: (ref: object) => ref,
    } as unknown as LoadedResponsibilities;
    const opener = createResponsibilityOpener({
      m: ((message: string) => message) as never,
      isBeside: false,
      openThread,
      openChat: (_ref, then) => void arrivals.push(() => then("page")),
      reply,
      beginVisit: createVisits(),
      missing: new Set(),
      setMissing: () => undefined,
    });
    return { arrivals, openThread, opener, reply, source };
  };
  const place: ResponsibilityPlace = {
    type: "message",
    threadRef: main,
    messageId: MessageId.make("m1"),
    by: "captain",
    text: "Which colour?",
    sentAt: "2026-12-28T20:30:00.000Z",
  };

  it("shows the message and lets the user answer it", () => {
    const { arrivals, opener, reply, source } = setup();
    const key = scopedThreadKey(main);
    opener.openPlace(place, source, true, { title: "Paint" });
    expect(reply.close).toHaveBeenCalledOnce();
    expect(reply.request).not.toHaveBeenCalled();
    arrivals[0]?.();
    expect(pendingJumpOf(key)).toMatchObject({ messageId: "m1", view: "page" });
    expect(reply.request).toHaveBeenCalledWith(key, place, { view: "page", raisesKeyboard: true });
    finishThreadMessageJump(key);
  });

  it("does nothing on arrival once the user has gone elsewhere", () => {
    const { arrivals, openThread, opener, reply, source } = setup();
    opener.openPlace(place, source, true, { title: "Paint" });
    const other = { type: "thread", threadRef: thread("other"), handler: null } as const;
    opener.openPlace(other, source, false, { title: "Paint" });
    expect(openThread).toHaveBeenCalledWith(thread("other"), null);
    arrivals[0]?.();
    expect(pendingJumpOf(scopedThreadKey(main))).toBeNull();
    expect(reply.request).not.toHaveBeenCalled();
  });
});
