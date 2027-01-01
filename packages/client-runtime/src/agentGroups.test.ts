import type { AgentGroupMentionPage, AgentGroupMentionRow } from "@t3tools/contracts/agentGroups";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { createGroupMentionPages } from "./agentGroups.ts";
import { createWorkDoneFeedAtoms } from "./workDone.ts";

const row = (id: string, minute: number): AgentGroupMentionRow => ({
  threadId: ThreadId.make(id),
  name: id,
  private: false,
  postId: MessageId.make(`${id}-post`),
  by: { threadId: ThreadId.make("agent"), handle: "agent" },
  text: "@user look",
  openAt: MessageId.make(`${id}-post`),
  updatedAt: `2026-12-28T20:${minute}:00.000Z`,
});

it("reads the group chats of every machine, and does not wait for one that has no such list", () => {
  type Answer = AsyncResult.AsyncResult<AgentGroupMentionPage, unknown>;
  const answers: Record<string, Answer> = {
    here: AsyncResult.success({
      mentions: [
        row("lamp", 10),
        row("trip", 30),
        { ...row("trip", 40), postId: MessageId.make("later"), about: MessageId.make("first") },
      ],
      settledCount: 2,
    }),
    there: AsyncResult.success({ mentions: [row("dinner", 20)], settledCount: 1 }),
    old: AsyncResult.failure(Cause.fail("404")),
    slow: AsyncResult.initial(true),
  };
  const pageOf = createGroupMentionPages(({ environmentId }) => Atom.make(answers[environmentId]!));
  const feedAtoms = createWorkDoneFeedAtoms(({ environmentId, list = "active", before }) =>
    pageOf({ environmentId, list, before }),
  );
  using registry = Object.assign(AtomRegistry.make(), {
    [Symbol.dispose](this: AtomRegistry.AtomRegistry) {
      this.dispose();
    },
  });
  const feedOf = (...machines: ReadonlyArray<string>) =>
    registry.get(
      feedAtoms(machines.map((name) => ({ key: name, environmentId: EnvironmentId.make(name) })))
        .feedAtom,
    );
  const feed = feedOf("here", "there", "old");
  expect(feed.items.map(({ entry }) => entry.id)).toEqual([
    "trip:first",
    "trip:trip-post",
    "dinner:dinner-post",
    "lamp:lamp-post",
  ]);
  expect(feed).toMatchObject({ isLoading: false, hasMore: false, settledCount: 3 });
  // One that is away has nobody wait for it.
  expect(feedOf("here", "slow")).toMatchObject({ isLoading: false, items: { length: 3 } });
});
