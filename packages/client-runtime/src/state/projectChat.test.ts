import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import type { ProjectChatMessage } from "../projectChat.ts";
import type { EnvironmentProject } from "./models.ts";
import { createProjectChatStarter } from "./projectChat.ts";

const STUDIO = EnvironmentId.make("env-studio");
const model = (name: string) => ({ instanceId: ProviderInstanceId.make("codex"), model: name });
const folder = {
  id: ProjectId.make("folder"),
  environmentId: STUDIO,
  title: "Folder",
  workspaceRoot: "/srv/folder",
  archivedAt: null,
} as unknown as EnvironmentProject;
const MAIN = { isRepo: true, refs: [{ name: "main", isDefault: true, current: true }] };
const away = Effect.fail("away");

function setup(scopes: ReadonlyArray<string> = [AuthOrchestrationOperateScope]) {
  const steps: string[] = [];
  const sent: Array<ProjectChatMessage<never>> = [];
  const machine: {
    scratch: Effect.Effect<unknown, string>;
    refs: Effect.Effect<unknown, string>;
    saves: boolean;
  } = { scratch: Effect.succeed(folder), refs: Effect.succeed(MAIN), saves: true };
  const contents = JSON.stringify({ defaultThreadEnvMode: "worktree" });
  const start = createProjectChatStarter<never>({
    registry: AtomRegistry.make(),
    projectEnvironment: {
      openScratch: { label: "openScratch", run: () => machine.scratch },
      readFile: () => Atom.make(AsyncResult.success({ exists: true, contents })),
    } as never,
    vcsEnvironment: { readRefs: { label: "readRefs", run: () => machine.refs } } as never,
    serverConfigsAtom: Atom.make(
      new Map([
        [STUDIO, { settings: DEFAULT_SERVER_SETTINGS, providers: [] }],
      ]) as unknown as ReadonlyMap<EnvironmentId, ServerConfig>,
    ),
    sessionStateAtom: () =>
      Atom.make(AsyncResult.success({ authenticated: true, scopes } as never)),
    enqueue: async (message) => {
      steps.push("saved");
      if (!machine.saves) throw new Error("disk full");
      sent.push(message);
    },
  });
  const run = (files: boolean, fields: Partial<Parameters<typeof start>[0]> = {}) =>
    start({
      environmentId: STUDIO,
      workspace: folder,
      workspaceHasThreads: true,
      draft: { text: "Hello", attachments: [] },
      modelSelection: model("picked"),
      ordinaryModelSelection: model("ordinary"),
      metadata: { commandId: "c", messageId: "m", threadId: "t", createdAt: "2026-12-28" },
      fileAsCoordinator: async (thread) => {
        steps.push(`filed ${thread.id}`);
        return files;
      },
      ...fields,
    });
  return { machine, run, sent, steps };
}

it("files the chat before its message can leave, in a worktree where the folder asks for one", async () => {
  const { run, sent, steps } = setup();
  expect(await run(true)).toMatchObject({ kind: "sent", message: { threadId: "t" } });
  expect(steps).toEqual(["filed t", "saved"]);
  expect(sent[0]).toMatchObject({
    modelSelection: { model: "picked" },
    creation: { workspaceMode: "worktree", branch: "main", captain: true, captainForProject: true },
  });
});

it("starts an ordinary chat when the project could not name it", async () => {
  const { run, sent } = setup();
  await run(false);
  expect(sent[0]?.modelSelection.model).toBe("ordinary");
  expect(sent[0]?.creation).not.toHaveProperty("captain");
});

it("starts in the machine's scratch folder where there is no other", async () => {
  const { machine, run, sent } = setup();
  await run(true, { workspace: null });
  expect(sent[0]?.creation.projectId).toBe("folder");
  machine.scratch = away;
  expect(await run(true, { workspace: null })).toEqual({ kind: "failed", failure: "no-workspace" });
});

it("says why nothing was sent, and files nothing it cannot start", async () => {
  expect(await setup([]).run(true)).toEqual({ kind: "failed", failure: "read-only" });
  const unread = setup();
  unread.machine.refs = away;
  expect(await unread.run(true)).toEqual({ kind: "failed", failure: "no-workspace" });
  expect(unread.steps).toEqual([]);
  const unsaved = setup();
  unsaved.machine.saves = false;
  expect(await unsaved.run(true)).toEqual({ kind: "failed", failure: "not-saved" });
});
