import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, expect, it } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { readPickedMachine } from "./newThreadProject";

const project = (environmentId: string) =>
  ({
    id: ProjectId.make(`demo-${environmentId}`),
    environmentId: EnvironmentId.make(environmentId),
    title: "demo",
    workspaceRoot: "/work/demo",
    repositoryIdentity: {
      canonicalKey: "github.com/example/demo",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "x" },
      rootPath: "/work/demo",
    },
  }) as unknown as EnvironmentProject;

const here = project("here");
const there = project("there");
const draftId = DraftId.make("draft");

const openDraft = (environmentSelection: "auto" | "manual") =>
  useComposerDraftStore.getState().setLogicalProjectDraftThreadId(
    deriveLogicalProjectKeyFromSettings(here, {
      sidebarProjectGroupingMode: "repository",
      sidebarProjectGroupingOverrides: {},
    }),
    scopeProjectRef(here.environmentId, here.id),
    draftId,
    { threadId: ThreadId.make("thread"), environmentSelection },
  );

beforeEach(() => {
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
});

it("finds the machine picked by hand for the empty draft a new thread takes over", () => {
  expect(readPickedMachine(there)).toBeNull();
  openDraft("auto");
  expect(readPickedMachine(there)).toBeNull();
  openDraft("manual");
  expect(readPickedMachine(there)).toBe(here.environmentId);
  expect(readPickedMachine(here)).toBe(here.environmentId);
  // With text in it a new thread opens a draft of its own.
  useComposerDraftStore.getState().setPrompt(draftId, "Fix the build");
  expect(readPickedMachine(there)).toBeNull();
});
