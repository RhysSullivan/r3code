import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  connectionFloatingStatus,
  forceStopNotice,
  threadFloatingStatus,
} from "./threadFloatingStatus.ts";

type Input = Parameters<typeof threadFloatingStatus>[0];

const child: Input["childInputs"][number] = {
  id: ThreadId.make("child"),
  environmentId: EnvironmentId.make("env"),
  title: "Child",
  hasPendingApprovals: true,
  lineage: {
    rootThreadId: ThreadId.make("parent"),
    parentThreadId: ThreadId.make("parent"),
    relationshipToParent: "subagent",
  },
};
const connection = connectionFloatingStatus({
  connectionError: null,
  connectionState: "offline",
  environmentLabel: "studio",
  onReconnect: () => {},
});
const everything = (): Input => ({
  connection,
  ready: true,
  runStop: { state: "unresponsive" },
  forceStop: { pending: false, onPress: () => {} },
  requestOpen: true,
  creation: "preparing",
  childInputs: [child],
  onOpenChild: () => {},
  goal: {
    presentation: { title: "Goal", usage: "2k tokens", objective: "Ship it" } as NonNullable<
      Input["goal"]
    >["presentation"],
    canClear: true,
    canResume: true,
    disabled: false,
    onOpen: () => {},
    onCommand: () => {},
  },
  extension: { label: "Pi · ready", onPress: () => {} },
});

describe("threadFloatingStatus", () => {
  it("shows the most urgent state, and each next one once the one before is over", () => {
    const input = everything();
    const kind = () => threadFloatingStatus(input)?.kind ?? null;
    expect(kind()).toBe("connection");
    Object.assign(input, { connection: null });
    expect(kind()).toBe("stop");
    Object.assign(input, { runStop: null });
    // The open request sits above the composer itself.
    expect(kind()).toBe(null);
    Object.assign(input, { requestOpen: false });
    expect(kind()).toBe("preparing");
    Object.assign(input, { creation: "failed" });
    expect(kind()).toBe(null);
    Object.assign(input, { creation: null });
    expect(kind()).toBe("child-input");
    Object.assign(input, { childInputs: [] });
    expect(kind()).toBe("goal");
    Object.assign(input, { goal: null });
    expect(kind()).toBe("extension");
    Object.assign(input, { ready: false });
    expect(kind()).toBe(null);
  });

  it("offers force stop only for a stop the agent ignores, and only where it is allowed", () => {
    const input = { ...everything(), connection: null };
    expect(threadFloatingStatus(input)).toMatchObject({
      unresponsive: true,
      action: { label: "Force stop", disabled: false },
    });
    expect(threadFloatingStatus({ ...input, forceStop: null })).toMatchObject({ action: null });
    expect(threadFloatingStatus({ ...input, runStop: { state: "stopping" } })).toMatchObject({
      unresponsive: false,
      action: null,
    });
  });

  it("sends the goal's own command from each action", () => {
    const onCommand = vi.fn();
    const input = everything();
    const status = threadFloatingStatus({
      ...input,
      connection: null,
      runStop: null,
      requestOpen: false,
      creation: null,
      childInputs: [],
      goal: { ...input.goal!, onCommand },
    });
    if (status?.kind !== "goal") throw new Error("no goal");
    for (const action of status.actions) action.onPress();
    expect(onCommand.mock.calls).toEqual([["/goal resume"], ["/goal clear"]]);
  });
});

it("says after a force stop only what kept running", () => {
  expect(forceStopNotice({ outcome: "releasing", sharedWithThreadIds: [] })?.title).toContain(
    "still shutting down",
  );
  expect(
    forceStopNotice({ outcome: "shared", sharedWithThreadIds: [ThreadId.make("other")] })?.message,
  ).toBe("It is shared with 1 working thread. Stop that thread to free it.");
});
