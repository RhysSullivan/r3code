import type { Responsibility } from "@t3tools/contracts/responsibility";
import { describe, expect, it } from "vite-plus/test";

import { unbackedPromise } from "./followThrough.ts";

// Tuesday, November 17.
const today = { year: 2026, month: 11, day: 17, weekDay: 2 };
const now = "2026-11-17T12:00:00.000Z";
const nothing = { isScheduled: false, isWorkedOn: false };

const promised = (
  note: string,
  covers: Partial<typeof nothing> = {},
  { previousNote, ...entry }: Partial<Responsibility> & { readonly previousNote?: string } = {},
) =>
  unbackedPromise({ status: "in_progress", note, ...entry } as Responsibility, previousNote, {
    today,
    now,
    ...nothing,
    ...covers,
  });

const HANDOVER =
  "The gate is ordered. Waiting for the joiner; if nothing came by Nov 27, I'll ask whether to call, since the price holds until Dec 8.";

describe("unbackedPromise", () => {
  it("finds a day that nothing would act on, also while a thread watches", () => {
    expect(promised(HANDOVER, { isWorkedOn: true })).toBe("Nov 27");
    expect(promised("Ordered the seeds for $9.50, here by Thursday, Nov 19.")).toBe(
      "Thursday, Nov 19",
    );
    expect(promised("The climbing beans stay inside until late April.")).toBe("late April");
    expect(promised("The token expires January 5, 2028.")).toBe("January 5, 2028");
    expect(promised("It goes live after the restart, planned for tomorrow.")).toBe("tomorrow");
  });

  it("finds a wait that no thread is on", () => {
    const note = "Painted; waiting for this morning's second coat to dry.";
    expect(promised(note)).toBe("waiting for this morning's second coat to dry");
    expect(promised(note, { isWorkedOn: true })).toBeUndefined();
    expect(promised("The fix is ready and waiting for your yes.")).toBeUndefined();
  });

  it("leaves ordinary dates alone", () => {
    for (const note of [
      "Writing it down for Sat, Feb 20, starts 7 PM.",
      "Checking the forecast, the ladder and the mill's opening hours for Jan 19.",
      "Both drafts from October 24 are being checked before anything ships.",
      "The old card expired by Jan 8, 2026 and the lease was renewed until December 30, 2025.",
      "The mill got your order on Nov 17 and has until tonight.",
      "The first newsletter went out on Nov 16; next is a list of who wants it.",
    ]) {
      expect(promised(note), note).toBeUndefined();
    }
  });

  it("is quiet once something covers it or it was said before", () => {
    expect(promised(HANDOVER, { isScheduled: true })).toBeUndefined();
    expect(promised(HANDOVER, {}, { status: "done" })).toBeUndefined();
    expect(
      promised(HANDOVER, {}, { snoozed: { until: "2026-11-25T17:00:00.000Z", at: now } }),
    ).toBeUndefined();
    expect(promised(`${HANDOVER} No news.`, {}, { previousNote: HANDOVER })).toBeUndefined();
  });
});
