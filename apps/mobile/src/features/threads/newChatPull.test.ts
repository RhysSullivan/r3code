import { expect, it } from "vite-plus/test";
import { beginNewChatPull, updateNewChatPull } from "@t3tools/client-runtime/thread-viewport";

it("requires a fresh pull at the top and disarms when the user changes their mind", () => {
  const start = beginNewChatPull(0, false);
  expect(updateNewChatPull(start, -46)).toBe("visible");
  expect(updateNewChatPull(start, -84)).toBe("armed");
  expect(updateNewChatPull("armed", -25)).toBe("tracking");
  expect(updateNewChatPull("tracking", 20)).toBe("idle");
});

it("ignores keyboard dismissal, scrolls through history, bounce and momentum", () => {
  for (const start of [
    beginNewChatPull(0, true),
    beginNewChatPull(130, false),
    beginNewChatPull(-56, false),
    "idle" as const,
  ]) {
    expect(updateNewChatPull(start, -112)).toBe("idle");
  }
});
