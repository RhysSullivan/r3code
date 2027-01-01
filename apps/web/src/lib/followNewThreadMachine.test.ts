import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { beforeEach, expect, it } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { followNewThreadMachine } from "./followNewThreadMachine";

const macbook = EnvironmentId.make("macbook");
const onServer: EnvironmentProject = {
  id: ProjectId.make("demo-server"),
  environmentId: EnvironmentId.make("server"),
  title: "demo",
  workspaceRoot: "/work/demo",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-01T00:00:00.000Z",
  scripts: [],
};
const draftId = DraftId.make("draft");
const store = () => useComposerDraftStore.getState();
const machine = () => store().getDraftSession(draftId)?.environmentId;

let open = true;
let askingProject = Atom.make<EnvironmentProject | null>(null);
const serverConnects = () => appAtomRegistry.set(askingProject, onServer);

beforeEach(() => {
  open = true;
  askingProject = Atom.make<EnvironmentProject | null>(null);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  store().setLogicalProjectDraftThreadId(
    "demo",
    scopeProjectRef(macbook, ProjectId.make("demo-macbook")),
    draftId,
    { threadId: ThreadId.make("thread") },
  );
  followNewThreadMachine(
    draftId,
    () => open,
    () => askingProject,
  );
});

it("moves the start page's empty draft once the machine that asks for new threads connects", () => {
  // As the composer fills in the checkout's own branch.
  store().setDraftThreadContext(draftId, { branch: "main", environmentSelection: "auto" });
  expect(machine()).toBe("macbook");
  serverConnects();
  expect(machine()).toBe("server");
});

it.each([
  ["typed", () => store().setPrompt(draftId, "Fix the build")],
  [
    "picked the machine",
    () => store().setDraftThreadContext(draftId, { environmentSelection: "manual" }),
  ],
  ["picked a branch", () => store().setDraftThreadContext(draftId, { branch: "feature" })],
  [
    "left",
    () => {
      open = false;
    },
  ],
])("leaves the draft where it is when the user %s first", (_, act) => {
  act();
  serverConnects();
  expect(machine()).toBe("macbook");
});
