import { MessageId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import type { ActivityItem } from "./activity.ts";
import { changeActivityItem, pendingActivityAtom, undoActivityItem } from "./activityChanges.ts";

const targets = { workDone: ["w1"], responsibilities: [] };
const item: ActivityItem = {
  id: "a:m1",
  changedAt: "",
  key: "a:lamp:m1",
  thing: "a:lamp",
  project: "a",
  at: "2026-12-28T20:10:00.000Z",
  title: "The lamp is ready",
  isTitled: false,
  picture: null,
  hasPage: false,
  known: { messageId: MessageId.make("m1"), text: "Ready.", at: "2026-12-29T20:43:30.000Z" },
  message: { id: MessageId.make("m1"), text: "The lamp is ready." },
  state: "active",
  until: null,
  settledAt: null,
  listedAt: "2026-12-28T20:10:00.000Z",
  targets,
  parts: [
    { ...targets, state: "active", until: null },
    {
      workDone: [],
      responsibilities: ["r1"],
      state: "snoozed",
      until: "2026-12-28T22:00:00.000Z",
    },
  ],
};

function setup() {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  return {
    registry,
    stateNow: () => registry.get(pendingActivityAtom).get(item.id)?.state,
    [Symbol.dispose]: () => {
      registry.dispose();
      vi.useRealTimers();
    },
  };
}
const sent = { _tag: "Success" };

it("shows a change at once and until the lists were read again", async () => {
  using test = setup();
  let finish = (_result: { readonly _tag: string }) => {};
  const done = changeActivityItem(
    test.registry,
    item,
    targets,
    { type: "settle" },
    () => new Promise<{ readonly _tag: string }>((resolve) => (finish = resolve)),
  );
  expect(test.stateNow()).toBe("settled");
  finish(sent);
  await done;
  expect(test.stateNow()).toBe("settled");
  // A machine that is slow must not bring it back.
  vi.advanceTimersByTime(60_000);
  expect(test.stateNow()).toBe("settled");
  vi.advanceTimersByTime(10 * 60_000);
  expect(test.stateNow()).toBeUndefined();
});

it("takes back what its machine could not do", async () => {
  using test = setup();
  await changeActivityItem(test.registry, item, targets, { type: "settle" }, async () => ({
    _tag: "Failure",
  }));
  expect(test.stateNow()).toBeUndefined();
});

it("keeps what the user did last", async () => {
  using test = setup();
  await changeActivityItem(test.registry, item, targets, { type: "settle" }, async () => sent);
  vi.advanceTimersByTime(8 * 60_000);
  await changeActivityItem(test.registry, item, targets, { type: "unsettle" }, async () => sent);
  vi.advanceTimersByTime(8 * 60_000);
  expect(test.stateNow()).toBe("active");
});

it("undoes each part, and stops at the first that its machine refuses", async () => {
  using test = setup();
  const sentTypes: string[] = [];
  const send = (results: ReadonlyArray<string>) => async (change: { readonly type: string }) => {
    sentTypes.push(change.type);
    return { _tag: results[sentTypes.length - 1] ?? "Success" };
  };
  await undoActivityItem(test.registry, item, { type: "settle" }, send([]));
  expect(sentTypes).toEqual(["restore", "snooze"]);
  expect(test.stateNow()).toBe("active");
  sentTypes.length = 0;
  const result = await undoActivityItem(test.registry, item, { type: "settle" }, send(["Failure"]));
  expect([result._tag, sentTypes, test.stateNow()]).toEqual(["Failure", ["restore"], undefined]);
});
