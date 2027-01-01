import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { MessageToolkit, repairChatMention, repairMessageArguments } from "./tools.ts";

const seen = "A thread opened the real app and saw the new list.";

// Captains whose chat kept an older definition call it `workDone`, or had only heard of that.
it.each([
  { sent: { mention: { title: "The list is live", proof: { seen } } }, taken: undefined },
  // Refused later, in words that say what a title is.
  { sent: { mention: { problem: true } }, taken: { title: "", problem: true } },
  { sent: { workDone: { proof: { seen } } }, taken: { proof: { seen } } },
  { sent: { workDone: { id: "w3", broke: true } }, taken: { id: "w3", problem: true } },
  { sent: { workDone: { proof: seen } }, taken: { proof: { seen } } },
  { sent: { workDone: { proof: "true" } }, taken: { proof: { seen: "true" } } },
  { sent: { workDone: { proof: JSON.stringify({ seen }) } }, taken: { proof: { seen } } },
  {
    sent: { workDone: { responsibilities: ["r33"] }, proof: seen },
    taken: { responsibilities: ["r33"], proof: { seen } },
  },
  { sent: { workDone: { id: "spring-cleaning" } }, taken: {}, notice: /T3 Code names each entry/ },
  { sent: { workDone: { title: "Five apps fixed" } }, taken: { title: "Five apps fixed" } },
  { sent: { workDone: { heading: "Five apps fixed" } }, taken: {}, notice: /takes only `title`/ },
  {
    sent: { workDone: { id: "w3", responsibilities: "r2" } },
    taken: { id: "w3", responsibilities: ["r2"] },
  },
  { sent: { workDone: true }, taken: {} },
  // Some providers send every optional argument.
  { sent: { workDone: null }, taken: null },
  { sent: { mention: null }, taken: null },
  { sent: { workDone: JSON.stringify({ proof: { seen } }) }, taken: { proof: { seen } } },
])("takes a captain's mention as it means it: $sent", ({ sent, taken, notice }) => {
  const message = "The list is live.";
  const repaired = repairMessageArguments({ message, ...sent });
  if (taken === undefined) return expect(repaired).toBeUndefined();
  expect(repaired).toEqual({
    message,
    ...(taken === null ? {} : { mention: { title: "", ...taken } }),
    ...(notice === undefined ? {} : { notice: expect.stringMatching(notice) }),
  });
});

it("takes the entries a captain's message is about, also as one id", () => {
  const message = "It is live.";
  expect(repairMessageArguments({ message, about: ["r2", "r3"] })).toBeUndefined();
  expect(repairMessageArguments({ message, about: "r2" })).toEqual({ message, about: ["r2"] });
  expect(repairMessageArguments({ message, about: null })).toEqual({ message });
});

it("lets a captain clear its status with an empty one", () => {
  const takes = Schema.is(MessageToolkit.tools.user_status_update.parametersSchema);
  expect(takes({ status: "" })).toBe(true);
  expect(takes({ status: "x".repeat(81) })).toBe(false);
});

it("lets a chat's notification without a title through to be refused with help", () => {
  const message = "Please sign the form.";
  expect(repairChatMention({ message, mention: { wait: true } })).toEqual({
    message,
    mention: { wait: true, title: "" },
  });
  expect(repairChatMention({ message, mention: { title: "Sign the form" } })).toBeUndefined();
  expect(repairChatMention({ message })).toBeUndefined();
});
