import { describe, expect, it } from "vite-plus/test";

import {
  resolveComposerSendPresentation,
  resolveFollowUpDispatchMode,
} from "./composerSendPresentation.ts";

const idle = {
  editingQueuedMessage: false,
  running: false,
  canSteer: false,
  followUpBehavior: "queue",
  deliveryDeferred: false,
} as const;

describe("resolveComposerSendPresentation", () => {
  it("never promises steering the provider cannot do", () => {
    const presentation = resolveComposerSendPresentation({
      ...idle,
      running: true,
      canSteer: false,
      followUpBehavior: "steer",
    });

    expect(presentation.label).toBe("Queue");
    expect(presentation.action).toBe("queue");
    expect(presentation.alternate).toBeNull();
    expect(presentation.offersFollowUpChoice).toBe(false);
  });
});

describe("resolveFollowUpDispatchMode", () => {
  it("lets a message join a turn that is still being set up, unless it was meant to queue", () => {
    expect(resolveFollowUpDispatchMode("steer", true)).toBe("steer");
    // The server finds the turn that starts, even where this phone does not see it yet.
    expect(resolveFollowUpDispatchMode("auto", true)).toBe("auto");
    expect(resolveFollowUpDispatchMode("queue", true)).toBe("queue");
  });

  it("starts a turn in an idle chat and keeps the choice in a running one", () => {
    expect(resolveFollowUpDispatchMode("auto", false)).toBeNull();
    expect(resolveFollowUpDispatchMode("steer", false)).toBe("steer");
    expect(resolveFollowUpDispatchMode("queue", false)).toBe("queue");
  });
});
