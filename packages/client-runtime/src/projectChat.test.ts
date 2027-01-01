import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  asFiledChat,
  canStartProjectChat,
  newChatMessage,
  newWorktreeBase,
} from "./projectChat.ts";

const image = { id: "image-1", name: "photo.png" };
const message = (fields: Partial<Parameters<typeof newChatMessage<typeof image>>[0]> = {}) =>
  newChatMessage({
    project: {
      environmentId: EnvironmentId.make("env-studio"),
      id: ProjectId.make("folder"),
      title: "Folder",
      workspaceRoot: "/srv/folder",
    },
    workspace: { mode: "worktree", branch: "main" },
    isGitRepo: true,
    settings: { defaultRuntimeMode: "full-access", newWorktreesStartFromOrigin: true },
    managedPolicy: undefined,
    draft: { text: "  look at this ", attachments: [image] },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "picked" },
    metadata: { commandId: "c", messageId: "m", threadId: "t", createdAt: "2026-12-28" },
    ...fields,
  });

describe("the message that starts a project's chat", () => {
  it("has the picked model and attachments, and starts where the folder's settings say", () => {
    expect(message()).toMatchObject({
      threadId: "t",
      text: "look at this",
      attachments: [image],
      modelSelection: { instanceId: "codex", model: "picked" },
      runtimeMode: "full-access",
      creation: { projectId: "folder", branch: "main", startFromOrigin: true },
    });
    const local = message({ workspace: { mode: "local", branch: "feature" } });
    expect(local.creation).toMatchObject({ workspaceMode: "local", branch: null });
    expect(local.creation).not.toHaveProperty("startFromOrigin");
  });

  it("starts as a captain Labs does not gate only once the project names it", () => {
    const ordinary = { instanceId: ProviderInstanceId.make("codex"), model: "ordinary" };
    const filed = asFiledChat(message(), true, ordinary);
    expect(filed.creation).toMatchObject({ captain: true, captainForProject: true });
    expect(filed.modelSelection.model).toBe("picked");
    const unfiled = asFiledChat(message(), false, ordinary);
    expect(unfiled.creation).not.toHaveProperty("captain");
    expect(unfiled.modelSelection).toEqual(ordinary);
  });

  it("needs something to say, and a base for a new worktree unless its server picks one", () => {
    expect(canStartProjectChat(message())).toBe(true);
    expect(canStartProjectChat(message({ draft: { text: " ", attachments: [image] } }))).toBe(true);
    expect(canStartProjectChat(message({ draft: { text: " ", attachments: [] } }))).toBe(false);
    const noBase = { workspace: { mode: "worktree", branch: null } } as const;
    expect(canStartProjectChat(message(noBase))).toBe(false);
    expect(canStartProjectChat(message({ ...noBase, isGitRepo: false }))).toBe(true);
    expect(canStartProjectChat(message({ workspace: { mode: "local", branch: null } }))).toBe(true);
  });
});

it("starts a new worktree from the default branch, else from what is checked out here", () => {
  const branch = (name: string, is: "default" | "current" | "none" = "none", isRemote = false) => ({
    name,
    isDefault: is === "default",
    current: is === "current",
    isRemote,
  });
  const work = branch("work", "current");
  expect(newWorktreeBase([work, branch("origin/main", "default", true)])?.name).toBe("origin/main");
  expect(newWorktreeBase([branch("other"), work])?.name).toBe("work");
  expect(newWorktreeBase([branch("origin/work", "current", true)])).toBeNull();
});
