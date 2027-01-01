import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { projectCoordinatorDefaultModel } from "./listedModels.ts";

const personal = ProviderInstanceId.make("claudeAgent");
const work = ProviderInstanceId.make("work");
const codex = ProviderInstanceId.make("codex");

const driver = ProviderDriverKind.make("claudeAgent");

const claude = (
  instanceId: ProviderInstanceId,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-28T00:00:00.000Z",
  models: [
    { slug: "claude-opus-5-6", name: "Claude Opus 5.6", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
  ...overrides,
});

describe("the Claude account a project's main chat runs on", () => {
  it.each<{
    readonly name: string;
    readonly preferred: ProviderInstanceId | null;
    readonly work?: Partial<ServerProvider>;
    readonly disabled?: ReadonlyArray<ProviderInstanceId>;
    readonly expected: ProviderInstanceId | undefined;
  }>([
    { name: "is the configured default's", preferred: work, expected: work },
    { name: "is the first without a default", preferred: null, expected: personal },
    {
      name: "is the first when the default is another agent",
      preferred: codex,
      expected: personal,
    },
    {
      name: "is another when the default's is signed out",
      preferred: work,
      work: { auth: { status: "unauthenticated" } },
      expected: personal,
    },
    {
      name: "is another when the default's does not offer the model",
      preferred: work,
      work: { models: [] },
      expected: personal,
    },
    {
      name: "is never a disabled one",
      preferred: personal,
      disabled: [personal],
      expected: work,
    },
    {
      name: "is none when all are disabled",
      preferred: work,
      disabled: [personal, work],
      expected: undefined,
    },
  ])("$name", ({ preferred, disabled = [], expected, ...overrides }) => {
    const source = {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: Object.fromEntries(
          [personal, work].map((id) => [id, { driver, enabled: !disabled.includes(id) }]),
        ),
      },
      providers: [claude(personal), claude(work, overrides.work)],
    };
    expect(projectCoordinatorDefaultModel(source, null, preferred)?.instanceId).toBe(expected);
  });
});
