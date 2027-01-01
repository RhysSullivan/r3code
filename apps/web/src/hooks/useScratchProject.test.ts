import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { createScratchProjectActions } from "./useScratchProject";

const local = "local" as EnvironmentId;
const remote = "remote" as EnvironmentId;
const other = "other" as EnvironmentId;

function scratchEnvironment(
  environmentId: EnvironmentId,
  scratchWorkspaceRoot: string | null,
  newThreadsStartHere = false,
) {
  return {
    environmentId,
    connection: { phase: "connected" },
    serverConfig: { scratchWorkspaceRoot, settings: { newThreadsStartHere } },
  } as never;
}

function actions(
  primary: EnvironmentId | null,
  localRoot: string | null,
  remoteRoot: string | null = "/remote/scratch",
  remoteAsks = false,
  canOperate = true,
) {
  const environments = [
    scratchEnvironment(local, localRoot),
    scratchEnvironment(remote, remoteRoot, remoteAsks),
    scratchEnvironment(other, "/other/scratch"),
  ];
  return createScratchProjectActions({
    environments: () => environments,
    primaryEnvironmentId: () => primary,
    canOperate: () => canOperate,
    registry: AtomRegistry.make(),
    handleNewThread: async () => null,
  });
}

describe("scratchEnvironmentId", () => {
  it("prefers the primary environment over the one on screen", () => {
    expect(actions(local, "/local/scratch").scratchEnvironmentId(remote)).toBe(local);
    expect(actions(local, "/local/scratch").scratchEnvironmentId(null)).toBe(local);
  });

  it("prefers a machine that asks for new threads while it can take one", () => {
    const asks = (root: string | null) =>
      actions(local, "/local/scratch", root, true).scratchEnvironmentId(null);
    expect(asks("/remote/scratch")).toBe(remote);
    expect(asks(null)).toBe(local);
    // Nor does a machine count where this client may only read.
    const readOnly = actions(local, "/local/scratch", "/remote/scratch", true, false);
    expect(readOnly.scratchEnvironmentId(null)).toBe(local);
  });

  it("keeps a machine picked by hand while another asks for new threads", () => {
    const target = (remoteAsks: boolean) =>
      actions(local, "/local/scratch", "/remote/scratch", remoteAsks).scratchEnvironmentId(
        null,
        other,
      );
    expect(target(true)).toBe(other);
    expect(target(false)).toBe(local);
  });
});
