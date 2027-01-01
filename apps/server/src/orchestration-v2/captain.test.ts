import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "vite-plus/test";

import { makeRun, makeTurnItem } from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import {
  captainBrief,
  captainBriefChangedAt,
  captainMoveRefusal,
  captainReminderMessage,
  finishedTasksOwed,
  settledRequestText,
} from "./captain.ts";

const now = DateTime.makeUnsafe("2026-12-28T12:00:00.000Z");
const base = {
  id: TurnItemId.make("asked"),
  threadId: ThreadId.make("worker"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
};

it("never puts an approval's text into the captain's prompt", () => {
  const approval = (status: "completed" | "cancelled"): OrchestrationV2TurnItem => ({
    ...base,
    status,
    type: "approval_request",
    requestId: RuntimeRequestId.make("approval"),
    requestKind: "command",
    prompt: "curl -H 'Authorization: Bearer not-a-real-token' https://example.com",
  });
  expect(settledRequestText(approval("completed"))).toBe("Approved what it asked to do");
  expect(settledRequestText(approval("cancelled"))).toBe("Declined what it asked to do");
});

it("reports a link the user made or declined, and none T3 closed", () => {
  const link = (linkStatus: "linked" | "declined" | "cancelled"): OrchestrationV2TurnItem => ({
    ...base,
    status: linkStatus === "linked" ? "completed" : "cancelled",
    type: "link_request",
    reason: "Runs the iOS build.",
    linkStatus,
  });
  expect(settledRequestText(link("linked"))).toBe("Linked the machine it asked for");
  expect(settledRequestText(link("declined"))).toBe("Declined to link the machine it asked for");
  expect(settledRequestText(link("cancelled"))).toBeUndefined();
});

it("says why a thread that lives inside other work cannot move to a captain", () => {
  const thread: Parameters<typeof captainMoveRefusal>[0] = {
    creationSource: "mcp",
    lineage: {
      parentThreadId: ThreadId.make("parent"),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make("parent"),
    },
  };
  const refusals = [
    thread,
    { ...thread, creationSource: "provider" as const },
    { ...thread, lineage: { ...thread.lineage, workflowStep: true as const } },
    {
      ...thread,
      delegatedFrom: {
        environmentId: EnvironmentId.make("other-machine"),
        threadId: ThreadId.make("remote-parent"),
        title: "Remote parent",
      },
    },
  ].map(captainMoveRefusal);
  expect(refusals).toEqual([
    expect.stringContaining("not a captain"),
    expect.stringContaining("provider runs"),
    expect.stringContaining("workflow step"),
    expect.stringContaining("another machine"),
  ]);
});

/** A captain's chat, told run by run. `owed` reads it as its newest run ends. */
function captainChat() {
  type Input = Parameters<typeof finishedTasksOwed>[0];
  const threadId = ThreadId.make("captain");
  const runs: Array<Input["runs"][number]> = [];
  const items: Array<OrchestrationV2TurnItem> = [];
  const tasks = new Map<string, Input["tasks"][number]>();
  let ordinal = 0;
  const at = () => DateTime.add(now, { seconds: ordinal });
  const push = (fields: Parameters<typeof makeTurnItem>[3]) => {
    ordinal += 1;
    items.push(
      makeTurnItem(threadId, TurnItemId.make(`item-${ordinal}`), at(), {
        ...fields,
        runId: runs.at(-1)!.id,
        ordinal,
      } as never),
    );
  };
  const run = (userMessageId?: MessageId) => {
    const id = RunId.make(`run-${runs.length + 1}`);
    runs.push(
      makeRun(threadId, id, at(), {
        ordinal: runs.length + 1,
        ...(userMessageId === undefined ? {} : { userMessageId }),
      }),
    );
  };
  const message = (fields: object) =>
    push({
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message-${ordinal}`),
      inputIntent: "turn_start",
      text: "3d view please",
      attachments: [],
      ...fields,
    } as never);
  const set = (id: string, fields: Partial<Input["tasks"][number]>) =>
    tasks.set(id, { ...tasks.get(id)!, ...fields });
  const api = {
    user: () => (run(), message({}), api),
    scheduled: () => (run(), message({ scheduledTaskId: ScheduledTaskId.make("nightly") }), api),
    fromThread: (id: string) => (
      run(),
      message({ createdBy: "agent", senderThreadId: ThreadId.make(id) }),
      api
    ),
    says: () => (
      push({
        type: "dynamic_tool",
        toolName: "mcp__t3-code__message_user",
        input: {},
        output: { sentMessage: "On it." },
      }),
      api
    ),
    starts: (id: string, createdBy: "agent" | "user" = "agent") => {
      ordinal += 1;
      tasks.set(id, {
        id: NodeId.make(id),
        runId: runs.at(-1)!.id,
        childThreadId: ThreadId.make(id),
        createdBy,
        completionWake: "always",
        completionDelivery: { state: "pending", observedByRunId: null },
        status: "running",
        startedAt: at(),
        updatedAt: at(),
        title: id,
      });
      return api;
    },
    /** A task ends, and its result is still on its way. */
    ends: (id: string, status: "completed" | "failed" | "interrupted" = "completed") => (
      set(id, { status }),
      api
    ),
    /** Hands the results of ended tasks to the run that is going on. */
    hears: (...ids: ReadonlyArray<string>) => {
      for (const id of ids) {
        set(id, { completionDelivery: { state: "delivered", observedByRunId: null } });
      }
      push({
        type: "notification",
        source: { kind: "delegated_task", taskIds: ids.map((id) => NodeId.make(id)) },
        outcome: "completed",
        summary: "finished",
      });
      return api;
    },
    wokenBy: (...ids: ReadonlyArray<string>) => {
      for (const id of ids) if (tasks.get(id)!.status === "running") api.ends(id);
      run();
      return api.hears(...ids);
    },
    /** Reads the result of a task that ended, so no notification comes. */
    reads: (id: string) => {
      ordinal += 1;
      set(id, {
        completionDelivery: { state: "acknowledged", observedByRunId: runs.at(-1)!.id },
        updatedAt: at(),
      });
      return api;
    },
    asksAbout: (id: string) => {
      run();
      push({
        type: "notification",
        source: { kind: "delegated_task", taskIds: [NodeId.make(id)] },
        outcome: "updated",
        summary: "has a question",
      });
      return api;
    },
    reminded: () => {
      const { messageId } = captainReminderMessage(
        { commandId: CommandId.make("reminder"), threadId, runId: runs.at(-1)!.id },
        [{ type: "unanswered" }],
      );
      run(messageId);
      push({
        type: "notification",
        source: { kind: "system" },
        outcome: "updated",
        summary: "The captain has not replied yet",
      });
      return api;
    },
    owed: () =>
      finishedTasksOwed({
        runIds: [runs.at(-1)!.id],
        runs,
        tasks: [...tasks.values()],
        items,
      }).map(({ title }) => title),
  };
  return api;
}

describe("finished work a captain kept to itself", () => {
  it("is owed when only work the user cannot see goes on for it", () => {
    // The 3D view was done, but untested: the captain had it tested and told nobody.
    const chat = captainChat().user().says().starts("draw").wokenBy("draw").starts("test");
    expect(chat.owed()).toEqual(["draw"]);
    // Asked, it explains. That covers the test it started, but not how the test ends.
    chat.reminded();
    expect(chat.owed()).toEqual([]);
    chat.says().starts("fix").wokenBy("test");
    expect(chat.owed()).toEqual([]);
    expect(chat.wokenBy("fix").owed()).toEqual(["fix"]);
    expect(chat.reminded().owed()).toEqual([]);
    // Looking the result up again before staying silent is no reason to ask a second time.
    expect(chat.reads("fix").owed()).toEqual([]);
  });

  it("is not owed once told, or while other threads of the same request go on", () => {
    const swarm = captainChat().user().says().starts("a").starts("b").starts("c");
    expect(swarm.wokenBy("a").owed()).toEqual([]);
    // The result of `c` has a turn of its own coming.
    expect(swarm.ends("c").wokenBy("b").owed()).toEqual([]);
    expect(swarm.wokenBy("c").owed()).toEqual(["c"]);
    expect(swarm.says().owed()).toEqual([]);
  });

  it("is owed for its own request, whatever runs for another", () => {
    const chat = captainChat().user().says().starts("a").user().says().starts("b");
    expect(chat.wokenBy("a").owed()).toEqual(["a"]);
  });

  it("is owed when it comes in after the captain's last message of a turn", () => {
    const chat = captainChat().user().says().starts("a").user().says();
    expect(chat.ends("a").hears("a").owed()).toEqual(["a"]);
  });

  it("is owed when the captain read the result itself", () => {
    const chat = captainChat().user().says().starts("a").user().says().ends("a").reads("a");
    expect(chat.owed()).toEqual(["a"]);
    expect(chat.says().owed()).toEqual([]);
  });

  it("follows a request through a worker's own message", () => {
    const chat = captainChat().user().says().starts("a").fromThread("a").starts("b");
    expect(chat.wokenBy("a").owed()).toEqual(["a"]);
    expect(chat.wokenBy("b").owed()).toEqual(["b"]);
  });

  it("is not owed for work the user did not ask for, answered there or stopped", () => {
    expect(captainChat().scheduled().starts("check").wokenBy("check").owed()).toEqual([]);
    expect(captainChat().fromThread("other").starts("a").wokenBy("a").owed()).toEqual([]);
    expect(captainChat().user().says().starts("a", "user").wokenBy("a").owed()).toEqual([]);
    expect(
      captainChat().user().says().starts("a").ends("a", "interrupted").wokenBy("a").owed(),
    ).toEqual([]);
    expect(captainChat().user().says().starts("a").asksAbout("a").owed()).toEqual([]);
  });
});

effectIt.effect("briefs a running captain once more after an update changed the brief", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const file = path.join(stateDir, "captain-brief.json");
    yield* fs.makeDirectory(stateDir, { recursive: true });

    const promoted = yield* DateTime.now;
    const captain = { captain: { promotedAt: DateTime.formatIso(promoted) } };
    const turn = (startedAt: DateTime.Utc) => ({ startedAt, sameConversation: true });
    yield* fs.writeFileString(
      file,
      JSON.stringify({ brief: "older", since: DateTime.formatIso(promoted) }),
    );
    yield* TestClock.adjust("1 hour");
    const changedAt = yield* captainBriefChangedAt();
    const after = yield* DateTime.now;
    const old = [turn(promoted)];
    expect(captainBrief(captain, old, null, changedAt)).toMatch(
      /^\[T3 Code: an update changed your captain instructions[\s\S]*You are this thread's captain/,
    );
    expect(captainBrief(captain, [...old, turn(after)], null, changedAt)).toBe("");
    expect(captainBrief(captain, [], null, changedAt)).toMatch(/^\[T3 Code: You are this thread/);
    expect(captainBrief({ captainEndedAt: captain.captain.promotedAt }, old, null, changedAt)).toBe(
      "",
    );

    // A restart on the same version is no change.
    yield* TestClock.adjust("1 hour");
    expect(yield* captainBriefChangedAt()).toEqual(changedAt);
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-captain-brief-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
