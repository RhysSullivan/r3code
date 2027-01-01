import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { NotificationNeed } from "@t3tools/contracts/notificationNeed";
import { expect, it } from "vite-plus/test";

import { alertText, SUMMARY } from "./planAlerts.ts";
import type { PushAlert } from "./pushAlerts.ts";

const alert = (title: string, needs?: NotificationNeed): PushAlert & { place: string } => ({
  key: title,
  about: title,
  seenAs: title,
  at: "2026-12-31T12:00:00.000Z",
  urgency: needs === undefined ? "news" : "blocking",
  needs,
  threadId: ThreadId.make("chat"),
  title,
  place: "Garden",
});

it("says of whatever waits for the user what it wants, and nothing of news", () => {
  const body = (one: PushAlert) => alertText([one], "chat").body;
  expect(body(alert("Which herbs go in?", "reply"))).toBe("Needs your reply · Garden");
  expect(body(alert("The offer for the shed", "approve"))).toBe("Needs your approval · Garden");
  expect(body(alert("The weather service", "sign_in"))).toBe("Needs you to sign in · Garden");
  expect(body(alert("Buy the rain cover", "act"))).toBe("Something for you to do · Garden");
  expect(body(alert("The gate is painted"))).toBe("Garden");
  // It says so already.
  expect(body(alert("An agent needs your approval", "approve"))).toBe("Garden");
});

it("tells questions from things to do where many piled up", () => {
  const { title } = alertText(
    [
      alert("Which herbs go in?", "reply"),
      alert("The offer for the shed", "approve"),
      alert("The weather service", "sign_in"),
      alert("The gate is painted"),
    ],
    SUMMARY,
  );
  expect(title).toBe("2 questions, 1 thing to do and 1 result for you");
});
