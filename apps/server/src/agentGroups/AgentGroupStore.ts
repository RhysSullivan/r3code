import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { type AgentGroup, AgentGroupState, noticeLine } from "./agentGroups.ts";

const StateJson = Schema.fromJsonString(AgentGroupState);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);

/** Who follows which group and what they have read. The posts themselves are the group's chat. */
export class AgentGroupStore extends Context.Service<
  AgentGroupStore,
  {
    /** Settings → Labs → Group chats, and their records can be read. Off: no tools, notices or wakes. */
    readonly enabled: Effect.Effect<boolean>;
    readonly groups: Effect.Effect<ReadonlyArray<AgentGroup>>;
    readonly add: (group: AgentGroup) => Effect.Effect<void>;
    /** Changes one group and returns it as it is afterwards. */
    readonly change: (
      id: string,
      change: (group: AgentGroup) => AgentGroup,
    ) => Effect.Effect<AgentGroup | undefined>;
    readonly remove: (id: string) => Effect.Effect<void>;
    /** One value after each change, from now on. */
    readonly changes: Stream.Stream<void>;
    /** Runs one post, read or close in a group at a time, so what is unread always adds up. */
    readonly inTurn: (
      id: string,
    ) => <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** One try at a time for each wake owed to a linked environment, whoever makes it. */
    readonly sending: KeyedLock.KeyedLock<string>;
    /** The line about unread posts for a turn that starts now, and what to do once it was sent. */
    readonly notice: (
      threadId: ThreadId,
    ) => Effect.Effect<{ readonly text: string; readonly delivered: Effect.Effect<void> }>;
  }
>()("t3/agentGroups/AgentGroupStore") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ServerSettings.ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "agent-groups.json");

  const load = Effect.gen(function* () {
    if (!(yield* fs.exists(filePath))) return { groups: [] };
    return yield* fs.readFileString(filePath).pipe(Effect.flatMap(decodeState));
  });
  const loaded = yield* Effect.result(load);
  // Only this file says which turns worked in a private group. Going on without it would let search
  // show them, and the next change would write over it. So groups stay off until it is mended.
  const isReadable = Result.isSuccess(loaded);
  if (Result.isFailure(loaded)) {
    yield* Effect.logError("Group chats are off: their records could not be read", {
      cause: loaded.failure,
      filePath,
    });
  }
  const state = yield* Ref.make<AgentGroupState>(isReadable ? loaded.success : { groups: [] });
  const writes = yield* Semaphore.make(1);
  const events = yield* PubSub.sliding<void>(1);
  /** Takes effect once it is on disk. What cannot be saved fails, so nothing private is said first. */
  const update = (next: (groups: ReadonlyArray<AgentGroup>) => ReadonlyArray<AgentGroup>) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        if (!isReadable) return;
        const changed = { groups: next((yield* Ref.get(state)).groups) };
        const contents = yield* encodeState(changed);
        yield* writeFileStringAtomically({ filePath, contents }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );
        yield* Ref.set(state, changed);
        yield* PubSub.publish(events, undefined);
      }).pipe(Effect.orDie),
    );
  const groups = Effect.map(Ref.get(state), (current) => current.groups);
  const change: AgentGroupStore["Service"]["change"] = (id, edit) =>
    update((all) => all.map((group) => (group.id === id ? edit(group) : group))).pipe(
      Effect.andThen(groups),
      Effect.map((all) => all.find((group) => group.id === id)),
    );
  const enabled = settings.getSettings.pipe(
    Effect.map(({ agentGroupsEnabled }) => agentGroupsEnabled && isReadable),
    Effect.orElseSucceed(() => false),
  );
  const turns = new Map<string, Semaphore.Semaphore>();
  const sending = yield* KeyedLock.make<string>();

  return AgentGroupStore.of({
    enabled,
    groups,
    add: Effect.fn("AgentGroupStore.add")((group) => update((all) => [...all, group])),
    change,
    remove: Effect.fn("AgentGroupStore.remove")((id) =>
      update((all) => all.filter((group) => group.id !== id)),
    ),
    changes: Stream.fromPubSub(events),
    sending,
    inTurn: (id) => (self) =>
      Effect.suspend(() => {
        const turn = turns.get(id) ?? Semaphore.makeUnsafe(1);
        turns.set(id, turn);
        return turn.withPermits(1)(self);
      }),
    notice: Effect.fn("AgentGroupStore.notice")(function* (threadId) {
      const unheard = (yield* groups).flatMap((group) => {
        const member = group.members.find((candidate) => candidate.threadId === threadId);
        return member !== undefined && member.unread > member.told
          ? [{ group, unread: member.unread }]
          : [];
      });
      if (unheard.length === 0 || !(yield* enabled)) return { text: "", delivered: Effect.void };
      return {
        text: noticeLine(unheard),
        delivered: Effect.forEach(
          unheard,
          ({ group: { id }, unread }) =>
            change(id, (group) => ({
              ...group,
              members: group.members.map((member) =>
                member.threadId === threadId
                  ? { ...member, told: Math.min(member.unread, Math.max(member.told, unread)) }
                  : member,
              ),
            })),
          { discard: true },
        ).pipe(
          // The turn goes on without it; at worst its agent hears of the same posts again.
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not note that an agent heard of new posts", { cause }),
          ),
        ),
      };
    }),
  });
});

export const layer = Layer.effect(AgentGroupStore, make);
