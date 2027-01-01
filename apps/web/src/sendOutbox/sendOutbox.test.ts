import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { expect, it, vi } from "vite-plus/test";

import {
  answersOnTheWay,
  createSendOutbox,
  type OutboxAttempt,
  type OutboxEntry,
} from "./sendOutbox";
import type { SendOutboxStorage } from "./sendOutboxStorage";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
let commandCount = 0;

function message(id: string): OutboxEntry {
  return {
    id: MessageId.make(id),
    environmentId,
    threadId,
    createdAt: new Date(1_000 + id.charCodeAt(0)).toISOString(),
    text: id,
    send: {
      commandId: CommandId.make(`command-${id}`),
      input: {
        threadId,
        message: { messageId: MessageId.make(id), role: "user", text: id },
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      attachments: [],
      settings: {},
      compact: null,
      draft: { target: { environmentId, threadId }, text: id, draftId: null },
    },
    attempted: false,
    removing: false,
    failure: null,
  };
}

function memoryStorage(): SendOutboxStorage & { readonly stored: Map<string, OutboxEntry> } {
  const stored = new Map<string, OutboxEntry>();
  return {
    stored,
    load: async () => [...stored.values()],
    put: async (entry) => void stored.set(entry.id, entry),
    change: async (id, change) => {
      const before = stored.get(id);
      if (before === undefined) return undefined;
      const after = change(before);
      if (after === null) stored.delete(id);
      else stored.set(id, after);
      return { before, after };
    },
  };
}

/** A server that answers a repeated command from its receipt, behind a connection that can drop. */
function setup(storage = memoryStorage()) {
  let connected = true;
  const watchers = new Set<() => void>();
  const accepted = new Map<string, string>();
  const answers: OutboxAttempt[] = [];
  const queued = new Set<string>();
  const page = () => {
    const removedTooLate = vi.fn();
    const failedUnattended = vi.fn();
    const outbox = createSendOutbox({
      storage,
      newCommandId: () => CommandId.make(`retry-${(commandCount += 1)}`),
      isConnected: () => connected,
      watchConnection: (_id, changed) => {
        watchers.add(changed);
        return () => watchers.delete(changed);
      },
      deliver: async (entry, claim) => {
        if (!(await claim())) return { status: "gone" };
        const answer = answers.shift() ?? { status: "delivered" };
        // An answer that never arrives still leaves the message at the server.
        if (answer.status !== "failed") accepted.set(entry.send.commandId, entry.text);
        if (answer === connectionLost) connected = false;
        return answer;
      },
      withdraw: async (entry) => {
        if (queued.delete(entry.id)) return "withdrawn";
        return [...accepted.values()].includes(entry.text) ? "started" : "withdrawn";
      },
      exclusively: (_key, work) => work(),
      withPreviews: (entry) => entry,
      announce: () => undefined,
      released: () => undefined,
      removedTooLate,
      failedUnattended,
      delay: () => 1,
    });
    return { outbox, removedTooLate, failedUnattended };
  };
  return {
    storage,
    accepted,
    answers,
    queued,
    page,
    connect: (next: boolean) => {
      connected = next;
      for (const changed of watchers) changed();
    },
  };
}

const lostAnswer: OutboxAttempt = {
  status: "retry",
  failure: { reason: "Socket closed", refused: false },
};
const connectionLost: OutboxAttempt = { ...lostAnswer };
const refusal: OutboxAttempt = {
  status: "failed",
  failure: { reason: "No such model", refused: true },
  cause: undefined,
};
const waiting = { untilDelivered: false };

it("delivers messages sent while disconnected in order, once, after reconnecting", async () => {
  const server = setup();
  const { outbox } = server.page();
  server.connect(false);
  expect(await outbox.enqueue(message("a"), waiting).settled).toEqual({ status: "waiting" });
  expect(await outbox.enqueue(message("b"), waiting).settled).toEqual({ status: "waiting" });
  expect(outbox.useStore.getState().waitingIds.size).toBe(2);
  server.connect(true);
  await vi.waitFor(() => expect(outbox.useStore.getState().entries).toEqual([]));
  expect([...server.accepted.values()]).toEqual(["a", "b"]);
  expect(server.storage.stored.size).toBe(0);
});

it("repeats the same command when the answer is lost", async () => {
  const server = setup();
  server.answers.push(lostAnswer, lostAnswer);
  const { outbox } = server.page();
  expect(await outbox.enqueue(message("a"), { untilDelivered: true }).settled).toEqual({
    status: "delivered",
  });
  expect([...server.accepted.keys()]).toEqual(["command-a"]);
});

it("delivers what a closed page left behind", async () => {
  const server = setup();
  server.connect(false);
  await server.page().outbox.enqueue(message("a"), waiting).settled;
  const { outbox } = server.page();
  await outbox.start();
  expect(outbox.useStore.getState().waitingIds.has(MessageId.make("a"))).toBe(true);
  server.connect(true);
  await vi.waitFor(() => expect(server.storage.stored.size).toBe(0));
  expect([...server.accepted.values()]).toEqual(["a"]);
});

it("never delivers a message removed while it waited, also after a reload", async () => {
  const server = setup();
  server.connect(false);
  const { outbox } = server.page();
  await outbox.enqueue(message("a"), waiting).settled;
  await outbox.remove(MessageId.make("a"));
  expect(outbox.useStore.getState().entries).toEqual([]);
  const reloaded = server.page().outbox;
  await reloaded.start();
  server.connect(true);
  await reloaded.enqueue(message("b"), waiting).settled;
  expect([...server.accepted.values()]).toEqual(["b"]);
});

it("takes a message back at the server when its answer was lost", async () => {
  const server = setup();
  server.answers.push(connectionLost);
  server.queued.add("a");
  const { outbox, removedTooLate } = server.page();
  expect(await outbox.enqueue(message("a"), waiting).settled).toEqual({ status: "waiting" });
  expect(server.accepted.size).toBe(1);
  await outbox.remove(MessageId.make("a"));
  expect(outbox.find(MessageId.make("a"))?.removing).toBe(true);
  server.connect(true);
  await vi.waitFor(() => expect(outbox.useStore.getState().entries).toEqual([]));
  expect(server.queued.size).toBe(0);
  expect(removedTooLate).not.toHaveBeenCalled();
});

it("says so when the agent already had the removed message", async () => {
  const server = setup();
  const { outbox, removedTooLate } = server.page();
  await outbox.enqueue(message("a"), { untilDelivered: true }).settled;
  server.connect(false);
  await outbox.removeQueued(message("a"));
  server.connect(true);
  await vi.waitFor(() => expect(removedTooLate).toHaveBeenCalledOnce());
});

it("keeps a refused message, lets the next one through, and retries it as a new command", async () => {
  const server = setup();
  server.answers.push(refusal);
  const { outbox } = server.page();
  const first = outbox.enqueue(message("a"), waiting);
  const second = outbox.enqueue(message("b"), waiting);
  expect(await first.settled).toMatchObject({ status: "failed" });
  expect(await second.settled).toEqual({ status: "delivered" });
  expect(outbox.find(MessageId.make("a"))?.failure?.reason).toBe("No such model");
  server.connect(false);
  await outbox.retry(MessageId.make("a"));
  // A reload must repeat the command this page sends, not a third one.
  expect(server.storage.stored.get("a")?.send?.commandId).toBe(
    outbox.find(MessageId.make("a"))?.send?.commandId,
  );
  server.connect(true);
  await vi.waitFor(() => expect(outbox.useStore.getState().entries).toEqual([]));
  expect([...server.accepted.values()]).toEqual(["b", "a"]);
  expect(server.accepted.has("command-a")).toBe(false);
});

it("stops after several unanswered tries while connected, and keeps the message", async () => {
  const server = setup();
  server.answers.push(...Array.from({ length: 6 }, () => lostAnswer));
  const { outbox } = server.page();
  expect(await outbox.enqueue(message("a"), { untilDelivered: true }).settled).toMatchObject({
    status: "failed",
  });
  await outbox.retry(MessageId.make("a"));
  await vi.waitFor(() => expect(outbox.useStore.getState().entries).toEqual([]));
  expect([...server.accepted.keys()]).toEqual(["command-a"]);
});

it("sends again by itself when a stopping server could not say what became of a message", async () => {
  const server = setup();
  server.answers.push({ status: "failed", failure: lostAnswer.failure, cause: undefined });
  const { outbox } = server.page();
  expect(await outbox.enqueue(message("a"), waiting).settled).toMatchObject({ status: "failed" });
  server.connect(false);
  server.connect(true);
  await vi.waitFor(() => expect(outbox.useStore.getState().entries).toEqual([]));
  expect([...server.accepted.keys()]).toEqual(["command-a"]);
});

it("still sends when the browser refuses to save", async () => {
  const storage = memoryStorage();
  const server = setup({ ...storage, put: () => Promise.reject(new Error("no storage")) });
  const { outbox } = server.page();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { saved, settled } = outbox.enqueue(message("a"), waiting);
  expect(await saved).toBe(false);
  expect(await settled).toEqual({ status: "delivered" });
  warn.mockRestore();
});

it("counts what a waiting message answers, over a reload, until it fails or is taken back", async () => {
  const before = setup();
  const quote = serializeAssistantCitation({
    version: 1,
    environmentId,
    threadId,
    messageId: MessageId.make("question"),
    text: "In red?",
    start: 0,
    end: 7,
    prefix: "",
    suffix: "",
  });
  const reply = (id: string): OutboxEntry => {
    const entry = message(id);
    const send = entry.send!;
    const text = `${quote} Yes`;
    return {
      ...entry,
      send: { ...send, input: { ...send.input, message: { ...send.input.message, text } } },
    };
  };
  type Outbox = ReturnType<typeof before.page>["outbox"];
  const answered = (outbox: Outbox) =>
    answersOnTheWay(outbox.useStore.getState().entries).map(({ id, to }) => [id, ...to]);
  before.connect(false);
  const { outbox } = before.page();
  await outbox.enqueue(message("a"), waiting).settled;
  await outbox.enqueue(reply("b"), waiting).settled;
  expect(answered(outbox)).toEqual([["b", "question"]]);

  const server = setup(before.storage);
  server.connect(false);
  const reloaded = server.page().outbox;
  await reloaded.start();
  expect(answered(reloaded)).toEqual([["b", "question"]]);
  // It is refused: the question is open again, and the text is still there to send once more.
  server.answers.push({ status: "delivered" }, refusal);
  server.connect(true);
  await vi.waitFor(() => expect(answered(reloaded)).toEqual([]));
  expect(reloaded.find(MessageId.make("b"))?.failure).not.toBeNull();
  server.connect(false);
  await reloaded.retry(MessageId.make("b"));
  expect(answered(reloaded)).toEqual([["b", "question"]]);
  await reloaded.remove(MessageId.make("b"));
  expect(answered(reloaded)).toEqual([]);
});
