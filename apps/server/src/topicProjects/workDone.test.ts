import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { WORK_DONE_PAGE_SIZE } from "@t3tools/contracts/workDoneEntry";
import { describe, expect, it } from "vite-plus/test";

import {
  addMessage,
  announce,
  activityOverviewOf,
  awaitedIn,
  changeActivity,
  describeWorkDone,
  mayRepeat,
  NO_WORK_DONE,
  quotedEntry,
  sameAgain,
  shownMessages,
  startChain,
  staysSettled,
  toldAbout,
  workDoneGap,
  workDoneOverviewOf,
  workDonePage,
  type WorkDoneMessage,
  type WorkDoneState,
} from "./workDone.ts";

const threadId = ThreadId.make("captain");
const at = (minute: number) => `2026-12-28T20:${String(minute).padStart(2, "0")}:00.000Z`;
const message = (
  type: WorkDoneMessage["type"],
  minute: number,
  runId = `run-${minute}`,
): WorkDoneMessage => ({
  itemId: TurnItemId.make(`${type}-${minute}`),
  runId: RunId.make(runId),
  type,
  at: at(minute),
});
const send = (
  state: WorkDoneState,
  minute: number,
  news: Partial<Parameters<typeof announce>[1]> = {},
) => {
  const announced = announce(
    state,
    { threadId, text: `News ${minute}`, isInProgress: false, ...news },
    at(minute),
  );
  if (announced === undefined) throw new Error("unknown entry");
  return addMessage(announced.state, announced.id, message("news", minute));
};
const idsOf = (state: WorkDoneState, before?: string) =>
  workDonePage(state, { before, now: at(59) }).entries.map(({ id }) => id);

describe("work done", () => {
  it("shows an entry once its message is in the chat, and moves it up on newer news alone", () => {
    const announced = announce(
      NO_WORK_DONE,
      { threadId, text: "Building it", isInProgress: true },
      at(1),
    )!;
    expect(idsOf(announced.state)).toEqual([]);
    expect(workDoneOverviewOf(announced.state, at(59))).toBeUndefined();

    let state = addMessage(announced.state, "w1", message("news", 1));
    state = send(state, 2);
    expect(idsOf(state)).toEqual(["w2", "w1"]);
    state = addMessage(state, "w1", message("reply", 3));
    expect(idsOf(state)).toEqual(["w2", "w1"]);
    state = send(state, 4, { id: "w1", text: "It is ready" });
    expect(idsOf(state)).toEqual(["w1", "w2"]);
    expect(state.entries[0]).not.toHaveProperty("isInProgress");
  });

  it("tells what was said about an entry of the list last, also when it is newer word on an old one", () => {
    const about = { responsibilities: ["r1"] };
    let state = send(send(NO_WORK_DONE, 1, about), 2, about);
    state = send(send(state, 3, { id: "w1", text: "It is ready" }), 4);
    expect(toldAbout(state, "r1").map(({ text }) => text)).toEqual(["News 2", "It is ready"]);
  });

  it("opens with the latest news, under what the user wrote to get it", () => {
    const shown = (state: WorkDoneState) =>
      shownMessages(state.entries[0]!).map(({ itemId }) => itemId);
    let state = send(send(NO_WORK_DONE, 1, { isInProgress: true }), 2, { id: "w1" });
    expect(shown(state)).toEqual(["news-2"]);

    state = addMessage(state, "w1", message("reply", 3));
    state = addMessage(state, "w1", message("answer", 4));
    expect(shown(state)).toEqual(["news-2", "reply-3", "answer-4"]);

    state = send(state, 5, { id: "w1" });
    expect(shown(state)).toEqual(["reply-3", "news-5"]);
    state = addMessage(state, "w1", message("reply", 6));
    expect(shown(state)).toEqual(["reply-3", "news-5", "reply-6"]);
    state = send(state, 7, { id: "w1" });
    expect(shown(state)).toEqual(["reply-6", "news-7"]);
  });

  it("finds the entry a reply quotes, and which one a turn has to answer", () => {
    let state = send(send(NO_WORK_DONE, 1), 2);
    expect(quotedEntry(state, threadId, new Set(["news-1"]))?.id).toBe("w1");
    expect(quotedEntry(state, ThreadId.make("other"), new Set(["news-1"]))).toBeUndefined();
    state = addMessage(state, "w1", message("reply", 3, "turn"));
    state = addMessage(state, "w2", message("reply", 4, "turn"));
    expect(awaitedIn(state, RunId.make("turn"))?.entry.id).toBe("w2");
    expect(awaitedIn(state, RunId.make("another"))).toBeUndefined();
  });

  it("forgets what the user is done with before anything that is still open", () => {
    const [entry] = send(NO_WORK_DONE, 1).entries;
    const open = { ...entry!, id: "w1" };
    const done = { ...entry!, settledAt: at(2) };
    const full: WorkDoneState = {
      version: 1,
      nextId: 3_001,
      entries: [open, ...Array.from({ length: 2_999 }, (_, i) => ({ ...done, id: `w${i + 2}` }))],
    };
    const { entries } = startChain(full, threadId, message("reply", 5));
    expect(entries).toHaveLength(3_000);
    expect(entries.slice(0, 2).map(({ id }) => id)).toEqual(["w1", "w3"]);
    expect(entries.at(-1)?.id).toBe("w3001");
  });

  it("pages through entries without repeating or skipping one", () => {
    let state = NO_WORK_DONE;
    // Several in one minute, which the time alone cannot tell apart.
    for (let index = 0; index < WORK_DONE_PAGE_SIZE * 2 + 5; index += 1) {
      const minute = Math.floor(index / 4);
      const announced = announce(state, { threadId, text: "", isInProgress: false }, at(minute))!;
      state = addMessage(announced.state, announced.id, {
        ...message("news", minute),
        itemId: TurnItemId.make(`item-${index}`),
      });
    }
    const seen: string[] = [];
    let before: string | undefined;
    do {
      const page = workDonePage(state, { before, now: at(59) });
      seen.push(...page.entries.map(({ id }) => id));
      before = page.next;
    } while (before !== undefined);
    expect(seen).toHaveLength(WORK_DONE_PAGE_SIZE * 2 + 5);
    expect(new Set(seen).size).toBe(seen.length);
  });

  describe("in Activity", () => {
    const change = (
      state: WorkDoneState,
      fields:
        | { readonly type: "settle" | "unsettle" | "restore" | "wake" }
        | { readonly type: "snooze"; readonly until: string },
      minute: number,
      ids: ReadonlyArray<string> = ["w1"],
    ) => changeActivity(state, { ...fields, workDone: ids, responsibilities: [] }, at(minute));
    const listOf = (state: WorkDoneState, list: "active" | "settled", minute = 59) =>
      workDonePage(state, { list, now: at(minute) }).entries.map(({ id }) => id);
    const latestAt = (state: WorkDoneState, minute = 59) =>
      workDoneOverviewOf(state, at(minute))?.latestAt;

    it("keeps what the user is done with away, and gives it the newer words", () => {
      const both = send(send(NO_WORK_DONE, 1), 2);
      let state = change(both, { type: "settle" }, 5);
      expect(listOf(state, "active")).toEqual(["w2"]);
      expect(listOf(state, "settled")).toEqual(["w1"]);
      // Clients from before this show everything.
      expect(idsOf(state)).toEqual(["w2", "w1"]);
      expect(activityOverviewOf(state, at(6))).toEqual({ snoozed: [], settledCount: 1 });
      // Taken back out it is on top, and an undone click leaves it where it was.
      expect(listOf(change(state, { type: "unsettle" }, 6), "active")).toEqual(["w1", "w2"]);
      expect(listOf(change(state, { type: "restore" }, 6), "active")).toEqual(["w2", "w1"]);
      expect(latestAt(change(state, { type: "unsettle" }, 6))).toBe(at(2));

      state = addMessage(state, "w1", message("answer", 7));
      expect(listOf(state, "settled")).toEqual(["w1"]);
      state = send(state, 8, { id: "w1", title: "It is ready, in blue" });
      expect(listOf(state, "active")).toEqual(["w2"]);
      expect(state.entries[0]).toMatchObject({ title: "It is ready, in blue", settledAt: at(5) });
      expect(latestAt(state)).toBe(at(2));
      expect(staysSettled(state, "w1")).toBe(true);
    });

    it("brings back what the user has to act on, or what broke after it was fine", () => {
      const done = change(
        send(NO_WORK_DONE, 1, { title: "The lamp works" }),
        { type: "settle" },
        2,
      );
      const isBack = (state: WorkDoneState, news: Parameters<typeof send>[2]) =>
        listOf(send(state, 9, { id: "w1", ...news }), "active").length === 1;
      expect(isBack(done, { title: "Can I print a second lamp?" })).toBe(true);
      expect(isBack(done, { title: "Sign in to the lamp", waits: true })).toBe(true);
      expect(isBack(done, { title: "The lamp went dark", isProblem: true })).toBe(true);
      expect(isBack(done, { title: "The lamp is blue now" })).toBe(false);
      expect(isBack(done, { title: "Which lamp?", isWithdrawn: true })).toBe(false);

      // A problem they put away is over for them: another one is new, and that it is fixed is not.
      const problem = send(NO_WORK_DONE, 1, { title: "The lamp went dark", isProblem: true });
      const known = change(problem, { type: "settle" }, 2);
      expect(isBack(known, { title: "The lamp stopped halfway", isProblem: true })).toBe(true);
      const fixed = send(known, 5, { id: "w1", title: "The lamp works again" });
      expect(listOf(fixed, "active")).toEqual([]);
      expect(isBack(fixed, { title: "The lamp went dark again", isProblem: true })).toBe(true);

      // Settled while the message was on its way, it still asks something they have not seen.
      const news = { id: "w1", threadId, text: "Blue or red?", title: "Blue or red?" };
      const onItsWay = announce(send(NO_WORK_DONE, 1), { ...news, isInProgress: false }, at(2))!;
      const late = change(onItsWay.state, { type: "settle" }, 3);
      expect(listOf(addMessage(late, "w1", message("news", 4)), "active")).toEqual(["w1"]);
    });

    it("knows a question that would come back as the one the user knows", () => {
      const asked = send(NO_WORK_DONE, 1, { title: "Can I print the lamp?", waits: true });
      const again = { id: "w1", threadId, text: "", title: "Can I print the lamp? ", waits: true };
      expect(sameAgain(asked, { ...again, isInProgress: false })).toBeUndefined();
      const done = change(asked, { type: "settle" }, 2);
      expect(sameAgain(done, { ...again, isInProgress: false })?.id).toBe("w1");
      // One from before there were titles is known by how it begins.
      const untitled = send(NO_WORK_DONE, 1, { text: "Can I print the lamp?\n\nIt takes a day." });
      const old = change(untitled, { type: "settle" }, 2);
      expect(sameAgain(old, { ...again, isInProgress: false })?.id).toBe("w1");
      const other = { ...again, title: "Can I print the lamp in blue?", isInProgress: false };
      expect(sameAgain(done, other)).toBeUndefined();
      expect(sameAgain(done, { ...again, isInProgress: false, isWithdrawn: true })).toBeUndefined();
    });

    it("settles what the user replies to, also when it was snoozed", () => {
      const snoozed = change(send(NO_WORK_DONE, 1), { type: "snooze", until: at(30) }, 2);
      const state = addMessage(snoozed, "w1", message("reply", 3));
      expect(listOf(state, "settled")).toEqual(["w1"]);
      expect(state.entries[0]).not.toHaveProperty("snoozed");
      expect(latestAt(state, 31)).toBe("");
      // The reply is told of again whenever its turn moves on.
      const reopened = change(state, { type: "unsettle" }, 4);
      expect(addMessage(reopened, "w1", message("reply", 3))).toBe(reopened);
    });

    it("keeps a snoozed entry on top of its list for when it comes back, unread", () => {
      let state = send(send(send(NO_WORK_DONE, 1), 2), 3);
      state = change(state, { type: "snooze", until: at(30) }, 5);
      expect(listOf(state, "active", 10)).toEqual(["w1", "w3", "w2"]);
      expect(latestAt(state, 10)).toBe(at(3));
      expect(activityOverviewOf(state, at(10))).toEqual({ snoozed: [at(30)], settledCount: 0 });
      expect(latestAt(state, 30)).toBe(at(30));
      expect(activityOverviewOf(state, at(30)).snoozed).toEqual([]);
      expect(latestAt(change(state, { type: "wake" }, 6), 10)).toBe(at(3));

      // News waits with it, unless what it said no longer holds.
      expect(latestAt(send(state, 8, { id: "w1" }), 10)).toBe(at(3));
      expect(latestAt(send(state, 8, { id: "w1", isProblem: true }), 10)).toBe(at(8));
    });

    it("settles by itself what had nothing new for a week, until the user takes it back", () => {
      const later = "2027-01-04T21:00:00.000Z";
      const listed = (state: WorkDoneState, list: "active" | "settled") =>
        workDonePage(state, { list, now: later }).entries.map(({ id }) => id);
      const state = send(NO_WORK_DONE, 1);
      expect(listed(state, "settled")).toEqual(["w1"]);
      const back = changeActivity(
        state,
        { type: "unsettle", workDone: ["w1"], responsibilities: [] },
        later,
      );
      expect(listed(back, "active")).toEqual(["w1"]);
      // Nobody answered a question by letting it get old.
      const asked = send(NO_WORK_DONE, 1, { title: "Can I print the lamp?" });
      expect(listed(asked, "active")).toEqual(["w1"]);
      expect(listed(addMessage(asked, "w1", message("reply", 2)), "settled")).toEqual(["w1"]);
    });
  });

  it("keeps one problem in one entry, through every try until it is fixed", () => {
    const problem = { isProblem: true, responsibilities: ["r1"] };
    let state = send(send(send(NO_WORK_DONE, 1), 2, problem), 3, problem);
    expect(idsOf(state)).toEqual(["w2", "w1"]);
    // The user saw it. That does not make it fixed.
    state = addMessage(state, "w2", message("reply", 4));
    expect(describeWorkDone(state)).toContain(
      'w2 [problem, not fixed as far as they know] "News 3"',
    );
    expect(workDoneGap(state, "r1", at(59))).toContain(
      "w2 in their Notifications still says there is a problem",
    );
    // One that does not say what it is about may be the same one.
    const unclear = { threadId, isProblem: true, responsibilities: [] };
    expect(mayRepeat(state, unclear, at(5)).map(({ id }) => id)).toEqual(["w2"]);
    expect(mayRepeat(state, { ...unclear, id: "w2" }, at(5))).toEqual([]);
    expect(mayRepeat(state, { ...unclear, isProblem: false }, at(5))).toEqual([]);
    // Another problem, and other news about the same thing, are entries of their own.
    expect(idsOf(send(state, 5, { ...problem, responsibilities: ["r2"] }))).toHaveLength(3);
    expect(idsOf(send(state, 5, { responsibilities: ["r1"] }))).toHaveLength(3);

    state = send(state, 6, { id: "w2" });
    expect(idsOf(state)).toEqual(["w2", "w1"]);
    expect(describeWorkDone(state)).not.toContain("problem");
    expect(workDoneGap(state, "r1", at(59))).toBeUndefined();
    expect(mayRepeat(state, unclear, at(7))).toEqual([]);
    expect(idsOf(send(state, 8, problem))).toEqual(["w3", "w2", "w1"]);
  });

  it("tells of a new problem in a new entry once the user is done with the last one", () => {
    const problem = { isProblem: true, responsibilities: ["r1"] };
    const done = addMessage(send(NO_WORK_DONE, 1, problem), "w1", message("reply", 2));
    const state = send(done, 3, problem);
    const listed = (list: "active" | "settled") =>
      workDonePage(state, { list, now: at(59) }).entries.map(({ id }) => id);
    expect([listed("active"), listed("settled")]).toEqual([["w2"], ["w1"]]);
    // Only the new one still has to be fixed.
    expect(describeWorkDone(state).match(/\[problem/gu)).toHaveLength(1);
    expect(workDoneGap(state, "r1", at(59))).toContain("w2 in their Notifications still says");
    expect(workDoneGap(send(state, 4, { id: "w2" }), "r1", at(59))).toBeUndefined();
  });

  it("points out that a notification still asks for something its captain is done with", () => {
    const about = { responsibilities: ["r1"] };
    const asked = send(NO_WORK_DONE, 1, { ...about, title: "Can I print it?", waits: true });
    const state = send(asked, 2, { ...about, title: "The lamp is printed" });
    expect(workDoneGap(state, "r1", at(59))).toContain("w1 in their Notifications still asks them");
    // An answer or taking it back is the end of it.
    expect(workDoneGap(addMessage(state, "w1", message("reply", 3)), "r1", at(59))).toBeUndefined();
    const withdrawn = send(state, 3, { id: "w1", title: "Printed", isWithdrawn: true });
    expect(workDoneGap(withdrawn, "r1", at(59))).toBeUndefined();
  });

  it("points out what a finished responsibility still lacks", () => {
    expect(workDoneGap(NO_WORK_DONE, "r1", at(59))).toContain("have nothing for it");
    const started = send(NO_WORK_DONE, 1, { responsibilities: ["r1"], isInProgress: true });
    expect(workDoneGap(started, "r1", at(59))).toContain("w1");
    expect(workDoneGap(send(started, 2, { id: "w1" }), "r1", at(59))).toBeUndefined();
  });
});
