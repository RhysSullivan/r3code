import { toolCallLines } from "@t3tools/client-runtime/work-log/item-detail";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "@effect/vitest";

import { firstLines } from "../../ui/outputSpans.ts";
import { workRowSpans } from "./workRowSpans.logic.ts";

const colors = { foreground: "fg", muted: "muted", danger: "red" };
const token = (content: string, color: string | null) => ({ content, color, fontStyle: null });
const highlight = {
  command: (code: string) =>
    code.split("\n").map((line) => [token(line.slice(0, 3), "blue"), token(line.slice(3), null)]),
  code: (code: string, language: string) => [[token(code, language)]],
};
const spans = (item: object, rest: Partial<Parameters<typeof workRowSpans>[0]>) =>
  workRowSpans({
    // Only the type and a tool's name decide how a row reads.
    item: item as OrchestrationV2TurnItem,
    call: null,
    fullDetail: null,
    output: null,
    exitCode: null,
    colors,
    highlight,
    ...rest,
  });

it("colors a command and sets its output and exit code apart", () => {
  expect(
    spans(
      { type: "command_execution" },
      { call: toolCallLines({ command: "git log" }), output: "one\ntwo", exitCode: 1 },
    ),
  ).toEqual([
    { text: "git", style: { color: "blue" } },
    { text: " log", style: { color: "fg" } },
    { text: "\n" },
    { text: "one\ntwo", style: { color: "muted" }, gap: 6 },
    { text: "\n" },
    { text: "exit 1", style: { color: "red" }, gap: 6 },
  ]);
});

it("puts code below its argument's name, and short values beside it", () => {
  const text = spans(
    { type: "dynamic_tool", toolName: "show_page" },
    { call: toolCallLines({ args: { html: "<p>", wide: true, title: "Beds" } }) },
  )
    .map((span) => span.text)
    .join("");
  expect(text).toBe("html\n<p>\nwide true\ntitle Beds");
});

it("keeps output that stands alone at the top", () => {
  expect(spans({ type: "web_search" }, { output: "found" })).toEqual([
    { text: "found", style: { color: "muted" } },
  ]);
});

it("folds a script after whole lines, wherever its spans end", () => {
  const text = (...parts: string[]) =>
    firstLines(
      parts.map((part) => ({ text: part })),
      2,
    )
      .map((span) => span.text)
      .join("");
  expect(text("a\nb\nc")).toBe("a\nb");
  expect(text("a", "\n", "b", "\n", "c")).toBe("a\nb");
  expect(text("a\n", "b")).toBe("a\nb");
});
