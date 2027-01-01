import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { composerDraftEnvironmentId } from "../../lib/composerAttachmentUploadQueue";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { asFiledChat, newChatMessage } from "./newChatMessage";
import { topicProjectScrollStep } from "./topicProjectDrag";
import { topicProjectDraftKey } from "./topicProjects";

const STUDIO = EnvironmentId.make("env-studio");
const MAC = EnvironmentId.make("env-mac");

describe("a chat started in a project", () => {
  const image = {
    id: "image-1",
    type: "image" as const,
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 3,
    previewUri: "file:///photo.png",
  };
  const message = () =>
    newChatMessage({
      project: {
        environmentId: STUDIO,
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
    });

  it("starts as a captain Labs does not gate only once the project names it", () => {
    const createThread = (sent: ReturnType<typeof message>) =>
      buildProjectThreadStartTurnInput({
        ...sent,
        ...sent.creation!,
        projectCwd: "/srv/folder",
        uploadedAttachments: [],
        modelSelection: sent.modelSelection!,
        runtimeMode: sent.runtimeMode!,
        interactionMode: sent.interactionMode!,
        startFromOrigin: false,
      }).bootstrap.createThread;
    const ordinary = { instanceId: ProviderInstanceId.make("codex"), model: "ordinary" };
    expect(createThread(asFiledChat(message(), true, ordinary))).toMatchObject({
      captain: true,
      captainForProject: true,
      modelSelection: { model: "picked" },
    });
    const unfiled = createThread(asFiledChat(message(), false, ordinary));
    expect(unfiled).not.toHaveProperty("captain");
    expect(unfiled.modelSelection).toEqual(ordinary);
  });

  it("uploads its unsent attachments to the project's machine", () => {
    expect(
      composerDraftEnvironmentId(topicProjectDraftKey(STUDIO, "evergreen"), [MAC, STUDIO], []),
    ).toBe(STUDIO);
  });
});

it("scrolls faster the closer a dragged project is to an edge", () => {
  const viewport = { top: 100, bottom: 700 };
  expect(topicProjectScrollStep(400, viewport, 10)).toBe(0);
  expect(topicProjectScrollStep(100, viewport, 10)).toBe(-5);
  expect(topicProjectScrollStep(900, viewport, 10)).toBe(5);
});
