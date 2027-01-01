import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";

import { checkHandledFor, withCheckHandler, withoutCheckHandler } from "./checkHandler.ts";

it("names one thread to bring in, through edits of the prompt, and none once a thread runs it", () => {
  const first = withCheckHandler("Sort the notes.", ThreadId.make("thread:one"));
  expect(checkHandledFor(first)).toBe("thread:one");
  const moved = withCheckHandler(first, ThreadId.make("thread:two"));
  expect(checkHandledFor(moved)).toBe("thread:two");
  expect(moved).not.toContain("thread:one");
  expect(withCheckHandler(moved, undefined)).toBe("Sort the notes.");
  expect(checkHandledFor("Sort the notes.")).toBeNull();
  // What a report about the check quotes keeps the script's output, and is no handled run itself.
  expect(withoutCheckHandler(`${moved}\n\nScript output\n"new"`)).toBe(
    'Sort the notes.\n\nScript output\n"new"',
  );
});
