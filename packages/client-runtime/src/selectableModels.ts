import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveReportedProviderEnabled } from "@t3tools/contracts/settings";
import { normalizeSelectionOptions } from "@t3tools/shared/model";

import { resolveProvidersForCwd } from "./providerSkills.ts";

export function isProviderEnabledForProject(
  config: ServerConfig | null | undefined,
  provider: ServerConfig["providers"][number] | undefined,
  projectId: ProjectId | null,
): boolean {
  if (!provider) {
    return false;
  }
  return config?.settings
    ? resolveReportedProviderEnabled(config.settings, projectId, provider)
    : provider.enabled;
}

export function isProjectDisabledOverride(
  config: ServerConfig | null | undefined,
  instanceId: ModelSelection["instanceId"],
  projectId: ProjectId | null,
): boolean {
  if (!projectId || !config?.settings) {
    return false;
  }
  return (
    config.settings.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId]
      ?.enabled === false
  );
}

const configsForCwd = new WeakMap<ServerConfig, Map<string | null, ServerConfig>>();

/**
 * The config as a project at `cwd` sees it, with that project's own provider models. The same
 * config and cwd give the same object, so options built from it stay cached.
 */
export function serverConfigForCwd<C extends ServerConfig | null | undefined>(
  config: C,
  cwd: string | null,
): C {
  if (!config) return config;
  let byCwd = configsForCwd.get(config);
  if (!byCwd) {
    byCwd = new Map();
    configsForCwd.set(config, byCwd);
  }
  let resolved = byCwd.get(cwd);
  if (!resolved) {
    const providers = resolveProvidersForCwd(config.providers, cwd);
    resolved = providers === config.providers ? config : { ...config, providers };
    byCwd.set(cwd, resolved);
  }
  return resolved as C;
}

/** A saved selection can name a model by an alias, such as Antigravity's default. */
export function findSelectedModel(
  provider: ServerConfig["providers"][number] | undefined,
  model: string,
) {
  return (
    provider?.models.find((candidate) => candidate.slug === model) ??
    provider?.models.find((candidate) => candidate.aliases?.includes(model))
  );
}

export function resolveSelectableModelSelection(
  config: ServerConfig | null | undefined,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): ModelSelection | null {
  if (!selection || !config) {
    return selection;
  }
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  // The new-thread picker never lists a hidden model, so a remembered one is stale.
  const model = findSelectedModel(provider, selection.model);
  if (
    model &&
    !model.isCustom &&
    config.settings?.providerModelPreferences?.[selection.instanceId]?.hiddenModels?.includes(
      model.slug,
    )
  ) {
    return null;
  }
  if (driver === "antigravity") {
    return isProjectDisabledOverride(config, selection.instanceId, projectId) ? null : selection;
  }
  return provider &&
    isProviderEnabledForProject(config, provider, projectId) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated"
    ? normalizeSelectionOptions(selection, driver, model?.capabilities)
    : null;
}

export function resolveDefaultableModelSelection(
  config: ServerConfig | null | undefined,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): ModelSelection | null {
  const usable = resolveSelectableModelSelection(config, selection, projectId);
  if (!usable || !config) {
    return usable;
  }
  const provider = config.providers.find((candidate) => candidate.instanceId === usable.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === usable.model);
  return provider?.driver !== "antigravity" && model?.isLegacy === true ? null : usable;
}

export function resolveNewTaskModelSelection(input: {
  readonly draftSelection: ModelSelection | null;
  readonly projectDefaultSelection: ModelSelection | null;
  readonly stickySelection: ModelSelection | null;
  readonly modelOptions: ReadonlyArray<{
    readonly selection: ModelSelection;
    readonly isDefault?: boolean | undefined;
    readonly isUnavailable?: boolean | undefined;
  }>;
}): ModelSelection | null {
  return (
    input.draftSelection ??
    input.projectDefaultSelection ??
    input.stickySelection ??
    input.modelOptions.find((option) => option.isDefault && !option.isUnavailable)?.selection ??
    input.modelOptions.find((option) => !option.isUnavailable)?.selection ??
    null
  );
}
