import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import { describe, expect, it } from "vite-plus/test";

import { mSource } from "gt-i18n";
import { contextChipEntries } from "./contextChips.logic.ts";

const records = [
  {
    version: 1,
    kind: "file",
    contextId: "plan",
    label: "plan.csv",
    attachmentId: "a1",
    name: "plan.csv",
    mimeType: "text/csv",
    sizeBytes: 2048,
  },
  {
    version: 1,
    kind: "thread",
    contextId: "tent",
    label: "Sort tent photos",
    environmentId: "env",
    threadId: "thread",
    title: "Sort tent photos",
  },
] as unknown as ReadonlyArray<ComposerContextRecord>;

describe("contextChipEntries", () => {
  it("names a file with its size, wraps a thread by its project's icon, and marks what is missing", () => {
    const entries = contextChipEntries({
      source:
        "[plan.csv](t3-context://v1/file/plan) [Sort tent photos](t3-context://v1/thread/tent) [Pump log](t3-context://v1/terminal/gone)",
      records,
      color: (accent) => accent || "text",
      fontFamily: "",
      threadIcons: new Map([["t3-context://v1/thread/tent", "https://icon"]]),
      resolve: mSource,
      locale: "en",
    });
    expect(
      entries.map((entry) => ({ icon: entry.icon, tint: entry.iconTint, pill: entry.pill?.label })),
    ).toEqual([
      { icon: "file-icons/pierre_table.png", tint: undefined, pill: "plan.csv · 2 KB" },
      { icon: "https://icon", tint: undefined, pill: undefined },
      {
        icon: "context-chip-icons/circle-dashed.png",
        tint: "text",
        pill: "Pump log (unavailable)",
      },
    ]);
  });
});
