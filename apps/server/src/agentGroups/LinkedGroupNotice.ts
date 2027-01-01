import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { type LinkedMessage } from "../peer/linkedMessage.ts";
import { noticeLine } from "./agentGroups.ts";

export interface LinkedHome {
  readonly environmentId: EnvironmentId;
  /** The thread there. */
  readonly threadId: ThreadId;
  /** The thread here that works for it. */
  readonly title: string;
  readonly limits: LinkedMessage["limits"];
}

/** Every turn waits for this, so a machine that is slow or away costs no more. */
const TIMEOUT = "2 seconds";
const Listed = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({
      group: Schema.String,
      name: Schema.String,
      you: Schema.optionalKey(Schema.String),
      unread: Schema.optionalKey(Schema.Number),
    }),
  ),
});
const NOTHING = { text: "", delivered: Effect.void };

/**
 * `AgentGroupStore.notice` for a thread whose group chats are in a linked environment. What it was
 * told of is only kept in memory: after a restart it hears of unread posts once more.
 */
export const make = Effect.gen(function* () {
  const peers = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const told = new Map<string, number>();
  return Effect.fn("LinkedGroupNotice.notice")(function* (threadId: ThreadId, home: LinkedHome) {
    if (Option.isNone(peers) || Option.isNone(environment)) return NOTHING;
    const { title, limits, environmentId, threadId: worksFor } = home;
    const listed = yield* environment.value.getEnvironmentId.pipe(
      Effect.flatMap((here) =>
        peers.value.call({
          environmentId,
          tool: "t3_group_list",
          arguments: {},
          limits,
          sender: { environmentId: here, threadId, title },
          worksFor,
          success: Listed,
        }),
      ),
      Effect.timeoutOption(TIMEOUT),
      // An older or silent one leaves the turn without the line. A mention still wakes the thread.
      Effect.orElseSucceed(() => Option.none<typeof Listed.Type>()),
    );
    if (Option.isNone(listed)) return NOTHING;
    const unheard = listed.value.groups.flatMap(({ group: id, name, you, unread = 0 }) => {
      const key = `${threadId}:${id}`;
      if (unread < (told.get(key) ?? 0)) told.delete(key);
      return you !== undefined && unread > (told.get(key) ?? 0)
        ? [{ group: { id, name }, unread }]
        : [];
    });
    if (unheard.length === 0) return NOTHING;
    return {
      text: noticeLine(unheard),
      delivered: Effect.sync(() => {
        for (const { group, unread } of unheard) told.set(`${threadId}:${group.id}`, unread);
      }),
    };
  });
});
