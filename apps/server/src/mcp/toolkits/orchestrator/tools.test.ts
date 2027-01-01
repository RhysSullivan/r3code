import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { shouldDirectlyHandoff } from "./handlers.ts";
import { OrchestratorToolkit } from "./tools.ts";

it("refuses a t3_thread_update whose fields do not fit its action", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.t3_thread_update.parametersSchema,
  );
  expect(Exit.isFailure(decode({ action: "rename" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "regenerate_title", title: "New" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "rename", title: "New", environmentId: undefined }))).toBe(
    true,
  );
});

it("directly hands off only to a reachable writable link outside approval-required mode", () => {
  const environmentId = EnvironmentId.make("environment:box");
  const reachable = { status: "reachable" as const, access: "full-access" as const };
  expect(shouldDirectlyHandoff("full-access", environmentId, reachable)).toBe(true);
  expect(shouldDirectlyHandoff("auto", environmentId, reachable)).toBe(true);
  expect(shouldDirectlyHandoff("auto-accept-edits", environmentId, reachable)).toBe(true);
  expect(shouldDirectlyHandoff("approval-required", environmentId, reachable)).toBe(false);
  expect(shouldDirectlyHandoff("auto", undefined, reachable)).toBe(false);
  expect(shouldDirectlyHandoff("auto", environmentId, undefined)).toBe(false);
  expect(
    shouldDirectlyHandoff("auto", environmentId, {
      status: "unreachable",
      access: "full-access",
    }),
  ).toBe(false);
  expect(
    shouldDirectlyHandoff("auto", environmentId, {
      status: "reachable",
      access: "read-only",
    }),
  ).toBe(false);
});
