import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ActivityChange } from "@t3tools/contracts/activityChange";

import {
  type ActivityAction,
  type ActivityItem,
  type ActivityTargets,
  type PendingActivity,
  pendingActivity,
  undoActivity,
} from "./activity.ts";

/**
 * Long enough for the lists to be read again, also from a machine that is slow. Until then a list
 * from before the click must not bring back what the user is done with. What changes later wins, see
 * `collectActivity`.
 */
const READ_AGAIN_MS = 10 * 60_000;

/** Long enough for a machine to do the same with that question in its other places. */
const FOLLOW_MS = 1_500;

/**
 * Counts what the user did with notifications. The lists of group chats and of ordinary chats are
 * read again with it, because their machines do not say when a question settled or came back there.
 */
export const activityFollowedAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("activity-followed"),
);

/** What the user just did, by message, until the lists say the same. */
export const pendingActivityAtom = Atom.make<ReadonlyMap<string, PendingActivity>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("activity-pending"),
);

/**
 * Shows what the user did with a message at once, and takes that back if its machine cannot do it.
 * `send` runs the changes one after another, up to the first that fails.
 */
async function showThenSend<Result extends { readonly _tag: string }>(
  registry: AtomRegistry.AtomRegistry,
  pending: PendingActivity,
  [first, ...others]: ReturnType<typeof undoActivity>,
  send: (change: ActivityChange) => Promise<Result>,
): Promise<Result> {
  const { id } = pending.item;
  registry.update(pendingActivityAtom, (all) => new Map(all).set(id, pending));
  const forget = () =>
    registry.update(pendingActivityAtom, (all) => {
      // The user did something else with it since.
      if (all.get(id) !== pending) return all;
      const rest = new Map(all);
      rest.delete(id);
      return rest;
    });
  let result = await send(first);
  for (const change of others) {
    if (result._tag !== "Success") break;
    result = await send(change);
  }
  if (result._tag === "Success") {
    // oxlint-disable-next-line effecttsgo/global-timers -- outlives the click, which has no Effect scope
    setTimeout(forget, READ_AGAIN_MS);
    // oxlint-disable-next-line effecttsgo/global-timers -- outlives the click, which has no Effect scope
    setTimeout(() => registry.update(activityFollowedAtom, (count) => count + 1), FOLLOW_MS);
  } else {
    forget();
  }
  return result;
}

/** Snoozes, settles or brings back a message. */
export const changeActivityItem = <Result extends { readonly _tag: string }>(
  registry: AtomRegistry.AtomRegistry,
  item: ActivityItem,
  targets: ActivityTargets,
  action: ActivityAction,
  send: (change: ActivityChange) => Promise<Result>,
): Promise<Result> =>
  showThenSend(
    registry,
    // oxlint-disable-next-line effecttsgo/global-date -- the moment of a click, outside any Effect
    pendingActivity(item, action, new Date().toISOString()),
    [{ ...action, ...targets }],
    send,
  );

/** Takes that back, so that each thing the message stands for is as it was. */
export const undoActivityItem = <Result extends { readonly _tag: string }>(
  registry: AtomRegistry.AtomRegistry,
  before: ActivityItem,
  action: ActivityAction,
  send: (change: ActivityChange) => Promise<Result>,
): Promise<Result> => {
  const { state, until, settledAt } = before;
  return showThenSend(
    registry,
    // oxlint-disable-next-line effecttsgo/global-date -- the moment of a click, outside any Effect
    { item: before, at: new Date().toISOString(), state, until, settledAt },
    undoActivity(before, action),
    send,
  );
};
