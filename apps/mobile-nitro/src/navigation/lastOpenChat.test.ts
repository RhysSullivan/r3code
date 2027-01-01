import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { createLastOpenChat } from "./lastOpenChat.logic.ts";

const studio = EnvironmentId.make("studio");
const chat = { environmentId: studio, threadId: ThreadId.make("garden") };
const other = { environmentId: studio, threadId: ThreadId.make("recipes") };

/** The app after a restart, with what it saved before. */
function start(saved: { readonly environmentId: string; readonly threadId: string } | null) {
  const registry = AtomRegistry.make();
  const isGone = Atom.make<boolean | null>(null).pipe(Atom.keepAlive);
  const world = { saved, open: vi.fn(), close: vi.fn() };
  const last = createLastOpenChat({
    registry,
    readSaved: () => world.saved,
    save: (next) => {
      world.saved = next;
    },
    isGoneAtom: () => isGone,
  });
  return {
    world,
    last,
    reopen: () => last.reopen(world),
    learn: (gone: boolean) => registry.set(isGone, gone),
  };
}

it("opens the chat again that was open when the app was left", () => {
  const before = start(null);
  before.last.record(chat, true);
  before.last.record(other, true);
  before.last.save();
  const after = start(before.world.saved);
  after.reopen();
  expect(after.world.open).toHaveBeenCalledWith(other);
});

it("keeps the last chat when the user went back to the list", () => {
  const { last, world } = start(null);
  last.record(chat, true);
  last.record(null, false);
  last.save();
  expect(world.saved).toEqual(chat);
});

it("closes the chat it opened once that turns out to be gone, for good", () => {
  const { last, world, reopen, learn } = start(chat);
  reopen();
  last.record(chat, true);
  learn(true);
  expect(world.close).toHaveBeenCalledTimes(1);
  last.save();
  expect(world.saved).toBeNull();
});

it("leaves a chat alone that was there", () => {
  const { world, reopen, learn } = start(chat);
  reopen();
  learn(false);
  learn(true);
  expect(world.close).not.toHaveBeenCalled();
});

it("leaves a chat alone that the user has gone on from", () => {
  const { last, world, reopen, learn } = start(chat);
  reopen();
  last.record(chat, false);
  learn(true);
  expect(world.close).not.toHaveBeenCalled();
});

it("does not open one that is known to be gone", () => {
  const { world, reopen, learn } = start(chat);
  learn(true);
  reopen();
  expect(world.open).not.toHaveBeenCalled();
});
