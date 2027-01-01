import { expect, it } from "@effect/vitest";

import { isBrokenCheck, isOutdatedByAnswer, noteBrokenCheck } from "./brokenCheck.ts";

const at = (time: string) => `2026-12-29T${time}:00.000Z`;
const reason = "Gate script exited with code 127.";

it("tells an agent at the second failure in a row, then once a day", () => {
  const first = noteBrokenCheck(
    reason,
    { lastRunAt: null, lastRunError: null },
    { now: at("08:00"), nextRunAt: at("08:05") },
  );
  expect(first.report).toBe(false);
  expect(isBrokenCheck(first.error)).toBe(true);

  const second = noteBrokenCheck(
    reason,
    { lastRunAt: null, lastRunError: first.error },
    { now: at("08:05"), nextRunAt: at("08:10") },
  );
  expect(second.report).toBe(true);

  const told = { lastRunAt: at("08:05"), lastRunError: second.error };
  const third = noteBrokenCheck(reason, told, { now: at("08:10"), nextRunAt: at("08:15") });
  expect(third).toEqual({ report: false, reason, error: second.error });
  const nextDay = { now: "2026-12-30T08:05:00.000Z", nextRunAt: "2026-12-30T08:10:00.000Z" };
  expect(noteBrokenCheck(reason, told, nextDay).report).toBe(true);
});

it.each([{ nextRunAt: "2026-12-30T08:00:00.000Z" }, { nextRunAt: null }])(
  "tells an agent at once when the next check is $nextRunAt",
  ({ nextRunAt }) => {
    const failed = { lastRunAt: null, lastRunError: "The thread was deleted." };
    expect(noteBrokenCheck(reason, failed, { now: at("08:00"), nextRunAt }).report).toBe(true);
  },
);

it("clears what earlier versions stored for a quiet check, but not a run's own failure", () => {
  expect(isOutdatedByAnswer("Gate script exited with code 1.")).toBe(true);
  expect(isOutdatedByAnswer("The thread was deleted.")).toBe(false);
});
