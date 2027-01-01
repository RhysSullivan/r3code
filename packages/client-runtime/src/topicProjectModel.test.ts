import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "./state/models.ts";
import { resolveTopicProjectModel, topicProjectWorkspace } from "./topicProjectModel.ts";
import type { TopicProject } from "./topicProjects.ts";

const STUDIO = EnvironmentId.make("env-studio");
const MAC = EnvironmentId.make("env-mac");

it("starts a project's main chat on Opus 5.6 low unless the user picked a model", () => {
  const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" };
  const serverConfig = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: { work: { driver: "claudeAgent" } },
    },
    providers: [
      ["codex", codex.model],
      ["claudeAgent", "claude-opus-5-6"],
      ["work", "claude-opus-5-6"],
    ].map(([instanceId, slug]) => ({
      instanceId,
      driver: instanceId === "codex" ? "codex" : "claudeAgent",
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: [{ slug, name: slug, isCustom: false, capabilities: null }],
    })),
  } as unknown as ServerConfig;
  const resolve = (picked: typeof codex | null, saved: typeof codex | null = codex, main = true) =>
    resolveTopicProjectModel({
      serverConfig,
      defaultModelSelection: saved,
      workspaceId: null,
      picked,
      lastUsed: codex,
      now: 0,
      coordinator: main,
      buildOptions: () => [],
    }).modelSelection;
  expect(resolve(null)).toEqual({
    instanceId: "claudeAgent",
    model: "claude-opus-5-6",
    options: [{ id: "effort", value: "low" }],
  });
  expect(resolve(codex)).toEqual(codex);
  const work = { instanceId: ProviderInstanceId.make("work"), model: "claude-opus-5-6" };
  expect(resolve(null, work)).toMatchObject(work);
  // A chat that could not join its project is an ordinary one.
  expect(resolve(null, codex, false)).toEqual(codex);
  expect(resolve(null, null, false)).toEqual(codex);
});

it("starts it in a folder of the page's own machine that is not archived", () => {
  const folder = (id: string, environmentId: EnvironmentId, archivedAt: string | null = null) =>
    ({
      id: ProjectId.make(id),
      environmentId,
      workspaceRoot: `/srv/${id}`,
      archivedAt,
    }) as unknown as EnvironmentProject;
  const thread = {
    id: ThreadId.make("t"),
    environmentId: STUDIO,
    projectId: ProjectId.make("used"),
    updatedAt: "2026-12-28T20:30:00.000Z",
  };
  const workspaceIn = (projects: ReadonlyArray<EnvironmentProject>) =>
    topicProjectWorkspace({
      environmentId: STUDIO,
      topicProject: {
        copies: [{ environmentId: STUDIO, project: { repos: [], threadIds: [thread.id] } }],
        assignedThreadIds: [thread.id],
      } as unknown as TopicProject,
      projects,
      threads: [thread] as never,
      threadsById: new Map([[thread.id, [thread]]]) as never,
    })?.id ?? null;
  expect(workspaceIn([folder("mac", MAC), folder("used", STUDIO)])).toBe("used");
  expect(workspaceIn([folder("mac", MAC), folder("used", STUDIO, "2026-12-29")])).toBeNull();
});
