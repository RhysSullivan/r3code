import { MessageId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  applyCaptainChange,
  applyUserChange,
  closingNote,
  type CaptainChange,
  type CaptainMessage,
  type ChatMessage,
  fillMessages,
  holdClosing,
  linkMessages,
  NO_RESPONSIBILITIES,
  ResponsibilityState,
  settleChat,
  toSource,
  trackChat,
  unaccountedMessages,
  waitsIn,
} from "./responsibilities.ts";

const readList = Schema.decodeSync(Schema.fromJsonString(ResponsibilityState));
const chat = ThreadId.make("chat");
const at = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const message = (minute: number, text = `ask ${minute}`, pending = false): ChatMessage => ({
  messageId: MessageId.make(`message-${minute}`),
  text,
  sentAt: at(minute),
  pending,
});
const source = (sent: ChatMessage) => toSource({ ...sent, threadId: chat });
const tracking = trackChat(NO_RESPONSIBILITIES, chat, at(0));

const captain = (state: ResponsibilityState, change: CaptainChange, minute = 50) => {
  const result = applyCaptainChange(state, change, at(minute));
  if (Result.isFailure(result)) throw new Error(result.failure);
  return result.success.state;
};
const settle = (
  state: ResponsibilityState,
  messages: ReadonlyArray<ChatMessage>,
  { runId = "run-1", canNudge = true, continues = false } = {},
) => settleChat(state, { threadId: chat, messages, runId, canNudge, continues, now: at(59) });
const missing = (state: ResponsibilityState, messages: ReadonlyArray<ChatMessage>) =>
  unaccountedMessages(state, chat, messages).map(({ messageId }) => messageId);

describe("accounting for the user's messages", () => {
  it("reminds the captain once, then lists what is still missing, and stops there", () => {
    const messages = [message(1), message(2)];
    const first = settle(tracking, messages);
    expect(first.nudge).toEqual(messages);
    expect(first.state.entries).toEqual([]);

    // The end of the same turn, reported again.
    expect(settle(first.state, messages)).toEqual(first);

    const second = settle(first.state, messages, { runId: "run-2" });
    expect(second.nudge).toEqual([]);
    expect(second.state.entries.map(({ status, title }) => [status, title])).toEqual([
      ["not_picked_up", "ask 1"],
      ["not_picked_up", "ask 2"],
    ]);

    const third = settle(second.state, messages, { runId: "run-3" });
    expect(third.nudge).toEqual([]);
    expect(third.state.entries).toHaveLength(2);
  });

  it("lists a message right away when the user stopped the turn", () => {
    const { state, nudge } = settle(tracking, [message(1)], { canNudge: false });
    expect(nudge).toEqual([]);
    expect(state.entries).toMatchObject([
      { status: "not_picked_up", sources: [{ messageId: "message-1", text: "ask 1" }] },
    ]);
  });

  it("keeps a message that waits behind a finished one", () => {
    const [done, waiting] = [message(1), message(2, "later", true)];
    const tracked = captain(tracking, { noAction: [done.messageId] });
    const afterFirst = settle(tracked, [done, waiting]);
    expect(afterFirst.nudge).toEqual([]);
    const delivered = message(2, "later");
    expect(settle(afterFirst.state, [done, delivered, message(3)]).nudge).toEqual([
      delivered,
      message(3),
    ]);
  });

  it("saves the reminder for the last of several queued turns", () => {
    const missed = message(1);
    const waiting = settle(tracking, [missed, message(2, "next", true)], { continues: true });
    expect(waiting.nudge).toEqual([]);
    expect(waiting.state.entries).toEqual([]);
    expect(settle(tracking, [missed, message(2, "next")]).nudge).toHaveLength(2);
  });

  it("does not ask again about accounted messages once their ids are forgotten", () => {
    const messages = [message(1), message(2), message(3)];
    const accounted = captain(tracking, { noAction: messages.map(({ messageId }) => messageId) });
    const { state } = settle(accounted, messages);
    expect(state.chat).toMatchObject({ since: at(3), accounted: ["message-3"], nudged: [] });
    expect(settle(state, messages).nudge).toEqual([]);
    expect(missing(state, messages)).toEqual([]);
  });

  it("replaces the placeholder with the entries the captain makes from its message", () => {
    const sent = message(1, "fix the login and also add dark mode");
    const listed = settle(tracking, [sent], { canNudge: false }).state;
    const state = captain(listed, {
      add: [
        { title: "Fix the login", sources: [source(sent)], handlers: [] },
        { title: "Add dark mode", sources: [source(sent)], handlers: [] },
      ],
    });
    expect(state.entries.map(({ title, status }) => [title, status])).toEqual([
      ["Fix the login", "not_started"],
      ["Add dark mode", "not_started"],
    ]);
    expect(missing(state, [sent])).toEqual([]);
  });

  it("picks a placeholder up in place", () => {
    const listed = settle(tracking, [message(1)], { canNudge: false }).state;
    const state = captain(listed, {
      update: [{ id: "r1", title: "Ask one", sources: [], handlers: [] }],
    });
    expect(state.entries).toMatchObject([{ id: "r1", title: "Ask one", status: "not_started" }]);
  });
});

describe("the captain's changes", () => {
  const thread = { type: "thread" as const, threadId: ThreadId.make("worker"), title: "Worker" };

  it("does not list the same ask twice when a call is repeated", () => {
    const change = {
      add: [{ title: "Fix the login", sources: [source(message(1))], handlers: [thread] }],
    };
    const state = captain(captain(tracking, change), change);
    expect(state.entries).toMatchObject([
      {
        id: "r1",
        status: "in_progress",
        handlers: [thread],
        sources: [{ messageId: "message-1" }],
      },
    ]);
    expect(state.entries).toHaveLength(1);
  });

  it("lists the same ask again when another message makes it", () => {
    const ask = (minute: number) => ({
      add: [{ title: "Fix the login", sources: [source(message(minute))], handlers: [] }],
    });
    expect(captain(captain(tracking, ask(1)), ask(2)).entries).toHaveLength(2);
  });

  it("changes nothing when one entry of a call does not exist", () => {
    const result = applyCaptainChange(
      tracking,
      {
        add: [{ title: "Fix the login", sources: [], handlers: [] }],
        update: [{ id: "r9", status: "done", sources: [], handlers: [] }],
      },
      at(50),
    );
    expect(Result.isFailure(result)).toBe(true);
  });

  it("puts an entry off until it moves on", () => {
    const until = "2026-12-28T19:30:00.000Z";
    const state = captain(NO_RESPONSIBILITIES, {
      add: [{ title: "Update the PC", status: "in_progress", sources: [], handlers: [] }],
    });
    const edit = (state: ResponsibilityState, fields: object, minute = 51) =>
      captain(state, { update: [{ id: "r1", sources: [], handlers: [], ...fields }] }, minute);
    const off = edit(state, { snoozeUntil: until });
    expect(off.entries[0]).toMatchObject({ status: "in_progress", snoozed: { until, at: at(51) } });
    expect(edit(off, { note: "Still off" }, 52).entries[0]?.snoozed?.at).toBe(at(51));
    for (const change of [{ snoozeUntil: null }, { status: "done" }]) {
      expect(edit(off, change, 52).entries[0]).not.toHaveProperty("snoozed");
    }
  });

  it("dates a closed entry and clears the date when it opens again", () => {
    const added = captain(tracking, { add: [{ title: "A", sources: [], handlers: [] }] });
    const closed = captain(
      added,
      { update: [{ id: "r1", status: "done", sources: [], handlers: [] }] },
      51,
    );
    expect(closed.entries[0]).toMatchObject({ status: "done", closedAt: at(51) });
    const reopened = applyUserChange(closed, { type: "reopen", id: "r1" }, at(52));
    expect(reopened?.state.entries[0]).not.toHaveProperty("closedAt");
    expect(reopened?.wakes).toBe(true);
  });
});

describe("the user's changes", () => {
  const listed = captain(tracking, {
    add: ["A", "B", "C"].map((title) => ({ title, sources: [], handlers: [] })),
  });
  const order = (state: ResponsibilityState | undefined) =>
    state?.entries.map(({ title }) => title);

  it("reorders the list and tells the captain without waking it", () => {
    const moved = applyUserChange(
      listed,
      { type: "move", id: "r3", targetId: "r1", placement: "before" },
      at(51),
    );
    expect(order(moved?.state)).toEqual(["C", "A", "B"]);
    expect(moved?.wakes).toBe(false);
    expect(moved?.state.untold).toHaveLength(1);
    expect(
      order(
        applyUserChange(
          listed,
          { type: "move", id: "r1", targetId: "r2", placement: "after" },
          at(51),
        )?.state,
      ),
    ).toEqual(["B", "A", "C"]);
  });

  it("wakes the captain for a new entry, and for a dropped one only if something works on it", () => {
    expect(applyUserChange(listed, { type: "add", title: "D" }, at(51))?.wakes).toBe(true);
    const drop = { type: "close", id: "r1", status: "dropped" } as const;
    expect(applyUserChange(listed, drop, at(51))?.wakes).toBe(false);
    const working = captain(listed, {
      update: [
        {
          id: "r1",
          sources: [],
          handlers: [{ type: "thread", threadId: ThreadId.make("worker"), title: "Worker" }],
        },
      ],
    });
    expect(applyUserChange(working, drop, at(51))?.wakes).toBe(true);
  });

  it("answers nothing for an entry that is gone", () => {
    expect(applyUserChange(listed, { type: "rename", id: "r9", title: "X" }, at(51))).toBe(
      undefined,
    );
  });
});

describe("the message an entry leads to", () => {
  const told = (minute: number, text: string, ...names: string[]): CaptainMessage => ({
    messageId: MessageId.make(`said-${minute}`),
    threadId: chat,
    text,
    sentAt: at(minute),
    names,
  });
  const add = (title: string, fields: object = {}) => ({
    title,
    sources: [],
    handlers: [],
    ...fields,
  });
  const leadsTo = (state: ResponsibilityState) =>
    state.entries.map(({ id, message }) => [id, message?.messageId]);

  it("is what the turn that changed the entry told the user", () => {
    const asked = told(
      12,
      "**The new trellis passed its check.** It is one long piece. Shall I saw the short test piece first?",
      "r1",
    );
    const state = captain(
      tracking,
      {
        add: [
          add("Redesign the trellis", {
            status: "in_progress",
            note: "Needs your OK on the trellis.",
          }),
        ],
      },
      11,
    );
    const linked = linkMessages(state, { said: [asked], startedAt: at(10), ended: true });
    expect(linked.entries[0]?.message).toMatchObject({
      messageId: "said-12",
      status: "in_progress",
    });
    expect(linked.discussed).toBeUndefined();
  });

  it("goes by the subject when a turn tells the user several things", () => {
    const said = [
      told(11, "On it. I am looking into the login problem."),
      told(12, "The dark mode colours are ready to look at."),
      told(13, "The login works again for everyone."),
      told(14, "Anything else?"),
    ];
    const state = captain(tracking, {
      add: [add("Fix the login"), add("Add dark mode"), add("Order paper")],
    });
    expect(leadsTo(linkMessages(state, { said, startedAt: at(10), ended: true }))).toEqual([
      ["r1", "said-13"],
      ["r2", "said-12"],
      ["r3", undefined],
    ]);
  });

  it("keeps the message when a later turn only tidies the entry", () => {
    const reported = linkMessages(
      captain(tracking, { add: [add("Fix the login", { status: "done" })] }, 11),
      { said: [told(12, "The login works again.")], startedAt: at(10), ended: true },
    );
    const tidied = captain(
      reported,
      { update: [{ id: "r1", note: "Live since noon.", sources: [], handlers: [] }] },
      21,
    );
    const other = { said: [told(22, "The paper is on its way.")], startedAt: at(20), ended: true };
    expect(leadsTo(linkMessages(tidied, other))).toEqual([["r1", "said-12"]]);
  });

  it("waits for the reminder's answer after a silent turn", () => {
    const state = captain(tracking, { add: [add("Fix the login", { status: "built" })] }, 11);
    const silent = linkMessages(state, { said: [], startedAt: at(10), ended: true });
    expect(silent).toBe(state);
    const unrelated = { said: [told(21, "Hello!")], startedAt: at(20), ended: false };
    expect(linkMessages(silent, unrelated)).toBe(silent);
    const answer = { said: [told(22, "The login fix is built.")], startedAt: at(20), ended: true };
    expect(leadsTo(linkMessages(silent, answer))).toEqual([["r1", "said-22"]]);
  });

  it("follows the runs of a schedule", () => {
    const scheduledTaskId = ScheduledTaskId.make("nightly");
    const state = linkMessages(
      captain(tracking, {
        add: [
          add("Keep the server tidy", {
            kind: "recurring",
            handlers: [{ type: "schedule", scheduledTaskId, title: "Nightly" }],
          }),
        ],
      }),
      { said: [told(51, "I will tidy it every night.")], startedAt: at(49), ended: true },
    );
    const run = { said: [told(58, "All clean.")], startedAt: at(57), scheduledTaskId, ended: true };
    expect(leadsTo(linkMessages(state, run))).toEqual([["r1", "said-58"]]);
  });

  it("is found once for entries from before it was kept", () => {
    const { discussed: _, ...state } = captain(
      tracking,
      {
        add: [
          add("Reconnect the weather service in Evergreen"),
          add("Publish the browser extension"),
          add("Order paper"),
        ],
      },
      30,
    );
    const turns = [
      {
        startedAt: at(4),
        endedAt: at(6),
        said: [told(5, "Reconnect the weather service, please.")],
      },
      { startedAt: at(29), endedAt: at(31), said: [] },
      { startedAt: at(40), endedAt: null, said: [told(41, "The browser extension is live.")] },
    ];
    const filled = fillMessages(state, turns);
    expect(leadsTo(filled)).toEqual([
      ["r1", "said-5"],
      ["r2", "said-41"],
      ["r3", undefined],
    ]);
    expect(filled).toMatchObject({ messagesFilled: true, messagesChecked: true });
  });

  const HINT = told(
    12,
    "On it. I'll remove the hint under the toolbar and the empty strip below it.",
  );

  it("is never one about other work, whatever changed in the same turn", () => {
    const state = captain(
      tracking,
      {
        add: [
          add("Decide on a stall at the spring fair", {
            note: "Jane asks for free seeds for 100 visitors.",
          }),
          add("Remove the hint under the toolbar"),
        ],
      },
      11,
    );
    const linked = linkMessages(state, { said: [HINT], startedAt: at(10), ended: true });
    expect(leadsTo(linked)).toEqual([
      ["r1", undefined],
      ["r2", "said-12"],
    ]);
  });

  it("is the one the captain sent for it, even if the words say nothing about it", () => {
    const state = captain(tracking, { add: [add("Order paper"), add("Fix the login")] }, 11);
    const said = [
      told(12, "Both arrive on Friday.", "r1"),
      told(13, "The paper order is on its way."),
      told(14, "The login works again."),
    ];
    const turn = { said, startedAt: at(10), ended: true };
    expect(leadsTo(linkMessages(state, turn))).toEqual([
      ["r1", "said-12"],
      ["r2", "said-14"],
    ]);
    // Also in a turn that left the list alone.
    const { discussed: _, ...quiet } = state;
    expect(leadsTo(linkMessages(quiet, turn))).toEqual([
      ["r1", "said-12"],
      ["r2", undefined],
    ]);
  });

  it("is put right once where it was about other work", () => {
    const asked = told(
      5,
      "Two things need you.\n\n**1. Take a stall at the spring fair?** Jane wants free seeds for 100 visitors.\n\n**2. Were the pots of the last fair ever paid?**",
    );
    const added = captain(
      tracking,
      {
        add: [
          add("Decide on a stall at the spring fair"),
          add("Remove the hint under the toolbar"),
          add("Order paper"),
        ],
      },
      11,
    );
    const { messageId, threadId, text, sentAt } = HINT;
    const wrong = {
      ...added,
      messagesFilled: true,
      entries: added.entries.map((entry) => ({
        ...entry,
        message: { messageId, threadId, text, sentAt, status: entry.status },
      })),
    };
    const turns = [
      { startedAt: at(4), endedAt: at(6), said: [asked] },
      { startedAt: at(10), endedAt: at(13), said: [HINT] },
    ];
    const right = fillMessages(wrong, turns);
    expect(leadsTo(right)).toEqual([
      ["r1", "said-5"],
      ["r2", "said-12"],
      ["r3", undefined],
    ]);
    expect(right.entries[1]).toBe(wrong.entries[1]);
    expect(leadsTo(fillMessages(right, turns))).toEqual(leadsTo(right));
  });
});

describe("closing an entry", () => {
  const asked = (minute: number, text: string) =>
    source({
      messageId: MessageId.make(`ask-${minute}`),
      text,
      sentAt: at(minute),
      pending: false,
    });
  const wish = asked(1, "Just water them whenever they need it. The hose is up to you.");
  const open = captain(tracking, {
    add: [{ title: "Automatic watering", status: "in_progress", sources: [wish], handlers: [] }],
  });
  const close = (state: ResponsibilityState, fields: object = {}) => {
    const held = holdClosing(state, {
      update: [
        { id: "r1", status: "done", note: "On everywhere.", sources: [], handlers: [], ...fields },
      ],
    });
    return { held: held.held, state: captain(held.state, held.change) };
  };

  it("shows the user's own words once before it closes", () => {
    const first = close(open);
    expect(first.state.entries[0]).toMatchObject({ status: "in_progress", note: "On everywhere." });
    expect(closingNote(first.held[0]!)).toContain("The hose is up to you.");
    const second = close(first.state);
    expect(second.held).toEqual([]);
    expect(second.state.entries[0]?.status).toBe("done");
    expect(second.state.closing).toBeUndefined();
  });

  it("shows them again after more words, or once work went on", () => {
    const first = close(open).state;
    const more = close(first, { sources: [asked(5, "And no quiet hours.")] });
    expect(more.held[0]?.sources.map(({ text }) => text)).toEqual([
      wish.text,
      "And no quiet hours.",
    ]);
    const wentOn = holdClosing(first, {
      update: [{ id: "r1", note: "Not yet.", sources: [], handlers: [] }],
    });
    expect(close(wentOn.state).held).toHaveLength(1);
  });

  it("closes at once what the user wrote nothing for, and never holds a drop", () => {
    const bare = captain(tracking, {
      add: [{ title: "Tidy up", status: "in_progress", sources: [], handlers: [] }],
    });
    expect(close(bare).state.entries[0]?.status).toBe("done");
    expect(close(open, { status: "dropped" }).state.entries[0]?.status).toBe("dropped");
  });
});

it("reads a list whose entries could wait for the user, and says which did", () => {
  const { entries, ...rest } = captain(tracking, {
    add: [
      {
        title: "Saw the trellis",
        status: "in_progress",
        note: "Your OK.",
        sources: [],
        handlers: [],
      },
      { title: "Fix the login", status: "in_progress", sources: [], handlers: [] },
    ],
  });
  const [print, login] = entries;
  const message = { messageId: "m1", threadId: chat, text: "Print it?", sentAt: at(5) };
  const old = {
    ...rest,
    entries: [
      {
        ...print,
        status: "needs_you",
        asks: "Print it?",
        settledAt: at(9),
        message: { ...message, question: "Print it?", status: "needs_you" },
        history: [{ at: at(5), by: "captain", type: "status", status: "needs_you" }],
      },
      // Its history alone says that it once did.
      { ...login, history: [{ at: at(5), by: "captain", type: "status", status: "needs_you" }] },
    ],
  };
  expect(waitsIn(old)).toEqual([{ id: "r1", question: "Print it?", isResolved: true }]);
  const read = readList(JSON.stringify(old));
  expect(read.entries[0]).toMatchObject({
    status: "in_progress",
    note: "Your OK.",
    message: { ...message, status: "in_progress" },
    history: [{ status: "needs_you" }],
  });
  expect(read.entries[0]).not.toHaveProperty("settledAt");
  expect(waitsIn(read)).toEqual([]);
});
