import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorktreeSubmodules } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  BEST_WORKER_ENVIRONMENT_ID,
  DEFAULT_SERVER_SETTINGS,
  WORKER_ENVIRONMENT_NOTE_MAX_CHARS,
} from "@t3tools/contracts/settings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import {
  defaultModelSelectionsAreMixed,
  getCustomModelOptionsByInstance,
} from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
} from "../../state/environments";
import { firstManagedDenial } from "../../state/managedPolicy";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { resolveEnvModeLabel, WORKTREE_SUBMODULES_LABELS } from "../BranchToolbar.logic";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { PULL_REQUEST_MERGE_METHOD_LABELS } from "../pullRequest/pullRequestDetail.logic";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { resolveDefaultModelSettingsPresentation } from "./ProjectDefaultsSettings.logic";
import type { ProjectSettingsCategory } from "./ProjectSettingsPanel";
import { ProjectSourceControlAccountRow } from "./SourceControlAccountSettings";
import { useSearchableSetting, useSettingsSubsection } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingSource,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const THIS_MACHINE = "this-machine";
const WORKTREE_SUBMODULES_OPTIONS = ["recursive", "top-level", "none"] as const;
function isWorktreeSubmodules(value: string | null): value is WorktreeSubmodules {
  return value !== null && (WORKTREE_SUBMODULES_OPTIONS as readonly string[]).includes(value);
}

export function ProjectDefaultsSettings({ category }: { category: ProjectSettingsCategory }) {
  const subsection = useSettingsSubsection();
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { scope, target, targets, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const clientSettings = useClientSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const representative = target
    ? environments.find((environment) => environment.environmentId === target.environmentId)
    : undefined;
  const providers =
    (representative?.serverConfig
      ? providersByEnvironment.get(representative.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, target?.projectId ?? null);
  const presentation = resolveDefaultModelSettingsPresentation(
    {
      entries,
      providers,
      settings,
      projectId: target?.projectId ?? null,
    },
    m,
  );
  const selection = presentation.selection;
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const activeEntry = entries.find((entry) => entry.instanceId === selection?.instanceId);
  const mixedModel = defaultModelSelectionsAreMixed(
    clientSettings,
    targets.map((candidate) => ({
      projectId: candidate.projectId,
      settings: candidate.settings,
      providers: providersByEnvironment.get(candidate.environmentId) ?? EMPTY_SERVER_PROVIDERS,
    })),
  );
  const automaticModel =
    targets.length > 0 &&
    targets.every((candidate) => candidate.settings.defaultModelSelection === null);
  const mixedFallback = useScopedSettingsMixed(["fallbackModelSelection"]);
  const fallbackSelection = settings.fallbackModelSelection ?? selection;
  const fallbackEntry = entries.find((entry) => entry.instanceId === fallbackSelection?.instanceId);
  const fallbackModelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    fallbackSelection?.instanceId,
    fallbackSelection?.model,
    { keepHiddenSelection: settings.fallbackModelSelection !== null && !mixedFallback },
  );
  const mixedPermissions = useScopedSettingsMixed(["defaultRuntimeMode"]);
  const PermissionIcon = runtimeModeConfig[settings.defaultRuntimeMode].icon;
  const mixedWorkspace = useScopedSettingsMixed(["defaultThreadEnvMode"]);
  const mixedAutoPull = useScopedSettingsMixed(["defaultAutoPull"]);
  const mixedAgentCredits = useScopedSettingsMixed(["removeAgentCreditsOnMerge"]);
  const mixedMergeMethod = useScopedSettingsMixed(["pullRequestMergeMethod"]);
  const modelSource = useScopedSettingSource(["defaultModelSelection"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  // A repository's account is a setting of its environment, so its checkouts there share one row.
  const accountTargets = targets.flatMap((candidate, index) =>
    candidate.projectId === null ||
    targets.findIndex((other) => other.environmentId === candidate.environmentId) !== index
      ? []
      : [{ ...candidate, projectId: candidate.projectId }],
  );
  const unavailable = connectedEnvironments.length === 0;
  const effective = target
    ? resolveProjectSettings(target.settings, null, null, null).settings
    : null;

  const modelDisabledReason = useScopedModelDisabledReason(
    "defaultModelSelection",
    settings,
    entries,
  );
  const effortDisabledReason = selection
    ? modelDisabledReason(selection.instanceId, selection.model)
    : null;

  const setModel = (value: ModelSelection | null) => {
    const reason = value ? modelDisabledReason(value.instanceId, value.model) : null;
    if (reason) {
      toastManager.add({
        type: "error",
        title: gt`Default model not saved`,
        description: reason,
      });
      return;
    }
    updateSettings({ defaultModelSelection: value });
  };

  const modelRow = (
    <SettingsRow
      serverScoped
      settingKeys={["defaultModelSelection"]}
      mixed={mixedModel}
      id="default-model"
      title={gt`Model`}
      description={
        isProjectScope
          ? gt`Model for new threads in this project.`
          : !unavailable && modelSource !== "project" && automaticModel && !mixedModel && selection
            ? gt`New threads use the current thread’s model or your last pick, then the model shown here. Projects can override this.`
            : gt`Default model for new threads. Projects can override it.`
      }
      status={
        mixedModel
          ? automaticModel
            ? gt`Automatic defaults differ. Select one environment or choose a shared model to edit effort.`
            : gt`Defaults differ. Select one environment or choose a shared model to edit effort.`
          : (presentation.providerNote ?? effortDisabledReason)
      }
      resetAction={
        settings.defaultModelSelection !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset default model to default`}
            onClick={() => setModel(null)}
          />
        ) : null
      }
      control={
        selection ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 @min-[32rem]/settings-row:justify-end">
            <ProviderModelPicker
              environmentId={representative?.environmentId ?? null}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              settingLabel={gt`Default model`}
              {...(mixedModel
                ? {
                    triggerLabel: automaticModel
                      ? gt`Automatic (mixed)`
                      : gt({ context: "values differ across targets" })`Mixed`,
                  }
                : {})}
              getModelDisabledReason={modelDisabledReason}
              onOpenProviderSetup={(instanceId) => {
                if (representative)
                  void navigate({
                    to: "/settings/providers",
                    search: { environmentId: representative.environmentId, instanceId },
                  });
              }}
              onInstanceModelChange={(instanceId, model) =>
                setModel(
                  pickModelSelection(mixedModel ? null : selection, instanceId, model, entries),
                )
              }
            />
            {!mixedModel && !presentation.providerNote && !effortDisabledReason && activeEntry ? (
              <TraitsPicker
                provider={activeEntry.driverKind}
                models={activeEntry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                closeOnClick={false}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  setModel(createModelSelection(selection.instanceId, selection.model, options))
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">
            {mixedModel
              ? gt({ context: "values differ across targets" })`Mixed`
              : gt`No providers available`}
          </span>
        )
      }
    />
  );
  const workspaceRow = (
    <SettingsRow
      serverScoped
      settingKeys={["defaultThreadEnvMode"]}
      mixed={mixedWorkspace}
      id={searchableSetting("new-threads").id}
      title={gt`Workspace`}
      description={
        isProjectScope
          ? gt`Where new threads in this project start.`
          : gt`Where new threads start. Projects and their t3.json can override it.`
      }
      resetAction={
        !isProjectScope && settings.defaultThreadEnvMode !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset default workspace to default`}
            onClick={() => updateSettings({ defaultThreadEnvMode: null })}
          />
        ) : null
      }
      control={
        <Select
          value={mixedWorkspace ? null : (effective?.defaultThreadEnvMode ?? null)}
          onValueChange={(value) => {
            if (value === "local" || value === "worktree")
              updateSettings({ defaultThreadEnvMode: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Default workspace`}>
            <SelectValue>
              {(value: string | null) =>
                value === "local" || value === "worktree"
                  ? resolveEnvModeLabel(value, m)
                  : unavailable
                    ? gt({ context: "setting value cannot be read" })`Unavailable`
                    : gt({ context: "values differ across targets" })`Mixed`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="local">{resolveEnvModeLabel("local", m)}</SelectItem>
            <SelectItem value="worktree">{resolveEnvModeLabel("worktree", m)}</SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );

  const fallbackRow = !isProjectScope ? (
    <SettingsRow
      serverScoped
      settingKeys={["fallbackModelSelection"]}
      mixed={mixedFallback}
      {...searchableSetting("fallback-model")}
      description={gt`Used for new threads when the default model's provider is out of usage.`}
      resetAction={
        mixedFallback || settings.fallbackModelSelection !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset fallback model to default`}
            onClick={() => updateSettings({ fallbackModelSelection: null })}
          />
        ) : null
      }
      control={
        fallbackSelection ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 @min-[32rem]/settings-row:justify-end">
            <ProviderModelPicker
              environmentId={representative?.environmentId ?? null}
              activeInstanceId={fallbackSelection.instanceId}
              model={fallbackSelection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={fallbackModelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              settingLabel={gt`Fallback model`}
              {...(mixedFallback
                ? { triggerLabel: gt({ context: "values differ across targets" })`Mixed` }
                : settings.fallbackModelSelection === null
                  ? { triggerLabel: gt({ context: "no fallback model" })`None` }
                  : {})}
              getModelDisabledReason={modelDisabledReason}
              onInstanceModelChange={(instanceId, model) => {
                const reason = modelDisabledReason(instanceId, model);
                if (reason) {
                  toastManager.add({
                    type: "error",
                    title: gt`Fallback model not saved`,
                    description: reason,
                  });
                  return;
                }
                updateSettings({
                  fallbackModelSelection: pickModelSelection(
                    mixedFallback ? null : settings.fallbackModelSelection,
                    instanceId,
                    model,
                    entries,
                  ),
                });
              }}
            />
            {settings.fallbackModelSelection !== null && fallbackEntry && !mixedFallback ? (
              <TraitsPicker
                provider={fallbackEntry.driverKind}
                models={fallbackEntry.models}
                model={fallbackSelection.model}
                modelOptions={fallbackSelection.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  updateSettings({
                    fallbackModelSelection: createModelSelection(
                      fallbackSelection.instanceId,
                      fallbackSelection.model,
                      options,
                    ),
                  })
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">
            <T>No providers available</T>
          </span>
        )
      }
    />
  ) : null;

  return (
    <SettingsSection
      {...subsection(
        category === "source-control" ? "source-control-defaults" : "project-defaults",
      )}
    >
      {category === "project" ? (
        <>
          {modelRow}
          {fallbackRow}
          {workspaceRow}
          <WorkersStartOnRow />
        </>
      ) : category === "general" ? (
        <>
          {modelRow}
          {fallbackRow}
          <SettingsRow
            serverScoped
            settingKeys={["defaultRuntimeMode"]}
            mixed={mixedPermissions}
            {...searchableSetting("default-permissions")}
            description={
              isProjectScope
                ? gt`Permissions for new threads in this project.`
                : gt`Default permissions for new threads. Projects can override them.`
            }
            resetAction={
              settings.defaultRuntimeMode !== DEFAULT_SERVER_SETTINGS.defaultRuntimeMode ? (
                <SettingResetButton
                  ariaLabel={gt`Reset default permissions to default`}
                  onClick={() =>
                    updateSettings({
                      defaultRuntimeMode: DEFAULT_SERVER_SETTINGS.defaultRuntimeMode,
                    })
                  }
                />
              ) : null
            }
            control={
              <Select
                value={mixedPermissions ? null : settings.defaultRuntimeMode}
                onValueChange={(value) => {
                  if (value) updateSettings({ defaultRuntimeMode: value });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Default permissions`}>
                  {!mixedPermissions && (
                    <PermissionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <SelectValue>
                    {mixedPermissions
                      ? gt({ context: "values differ across targets" })`Mixed`
                      : m(runtimeModeConfig[settings.defaultRuntimeMode].label)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {runtimeModeOptions.map((mode) => {
                    const option = runtimeModeConfig[mode];
                    const Icon = option.icon;
                    const managedReason = firstManagedDenial(
                      connectedEnvironments.map(
                        (environment) => environment.serverConfig?.managedPolicy,
                      ),
                      (policy) => managedRuntimeModeDenial(policy, mode, m),
                    );
                    return (
                      <SelectItem
                        key={mode}
                        value={mode}
                        disabled={managedReason !== undefined}
                        className="min-w-64"
                      >
                        <div className="grid gap-0.5">
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                            {m(option.label)}
                          </span>
                          <span className="text-xs leading-4 text-muted-foreground">
                            {managedReason ?? m(option.description)}
                          </span>
                        </div>
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            }
          />
          {workspaceRow}
          <NewThreadsStartHereRow />
          <WorkersStartOnRow />
        </>
      ) : (
        <>
          {isProjectScope
            ? accountTargets.map((candidate) => (
                <ProjectSourceControlAccountRow
                  key={candidate.environmentId}
                  environmentId={candidate.environmentId}
                  projectId={candidate.projectId}
                  environmentLabel={accountTargets.length > 1 ? candidate.label : null}
                />
              ))
            : null}
          <SettingsRow
            serverScoped
            settingKeys={["defaultAutoPull"]}
            mixed={mixedAutoPull}
            id="automatic-pull"
            title={gt`Automatically pull`}
            description={
              isProjectScope
                ? gt`Keeps this project's default branch current when the checkout has no local changes or commits.`
                : gt`Keeps the default branch current when the checkout has no local changes or commits. Projects can override it.`
            }
            resetAction={
              settings.defaultAutoPull ? (
                <SettingResetButton
                  ariaLabel={gt`Reset default automatic pull to default`}
                  tooltip={gt`Reset automatic pull to off`}
                  onClick={() => updateSettings({ defaultAutoPull: false })}
                />
              ) : null
            }
            control={
              <Switch
                aria-label={gt`Default automatic pull`}
                mixed={mixedAutoPull}
                checked={mixedAutoPull ? false : settings.defaultAutoPull}
                onCheckedChange={(enabled) => updateSettings({ defaultAutoPull: enabled })}
              />
            }
          />
          <SettingsRow
            serverScoped
            settingKeys={["removeAgentCreditsOnMerge"]}
            mixed={mixedAgentCredits}
            {...searchableSetting("remove-agent-credits-on-merge")}
            description={gt`Remove recognized agent credit lines from merge and squash messages on hosts that support it, keeping human co-authors. Includes auto-merge. Excludes merge queues, stack merges, and existing commits.`}
            resetAction={
              settings.removeAgentCreditsOnMerge ? (
                <SettingResetButton
                  ariaLabel={gt`Reset agent credit removal to default`}
                  tooltip={gt`Keep agent credits`}
                  onClick={() => updateSettings({ removeAgentCreditsOnMerge: false })}
                />
              ) : null
            }
            control={
              <Switch
                aria-label={gt`Remove agent credits when merging`}
                mixed={mixedAgentCredits}
                checked={mixedAgentCredits ? false : settings.removeAgentCreditsOnMerge}
                onCheckedChange={(enabled) =>
                  updateSettings({ removeAgentCreditsOnMerge: enabled })
                }
              />
            }
          />
          <SettingsRow
            serverScoped
            settingKeys={["pullRequestMergeMethod"]}
            mixed={mixedMergeMethod}
            {...searchableSetting("pull-request-merge-method")}
            description={
              isProjectScope
                ? gt`Pull requests in this project start with this method.`
                : gt`Pull requests start with this method. Last selected reuses whatever you chose most recently on this device.`
            }
            resetAction={
              settings.pullRequestMergeMethod !== null ? (
                <SettingResetButton
                  ariaLabel={gt`Reset default merge method to default`}
                  tooltip={gt`Reset to last selected`}
                  onClick={() => updateSettings({ pullRequestMergeMethod: null })}
                />
              ) : null
            }
            control={
              <Select
                value={mixedMergeMethod ? null : (settings.pullRequestMergeMethod ?? "last")}
                onValueChange={(value) => {
                  if (value === "last") updateSettings({ pullRequestMergeMethod: null });
                  else if (value === "merge" || value === "squash" || value === "rebase")
                    updateSettings({ pullRequestMergeMethod: value });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Default pull request merge method`}>
                  <SelectValue>
                    {(value: string | null) =>
                      value === "merge" || value === "squash" || value === "rebase"
                        ? m(PULL_REQUEST_MERGE_METHOD_LABELS[value])
                        : value === "last"
                          ? gt`Last selected`
                          : gt({ context: "values differ across targets" })`Mixed`
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="last">
                    <T>Last selected</T>
                  </SelectItem>
                  <SelectItem value="merge">{m(PULL_REQUEST_MERGE_METHOD_LABELS.merge)}</SelectItem>
                  <SelectItem value="squash">
                    {m(PULL_REQUEST_MERGE_METHOD_LABELS.squash)}
                  </SelectItem>
                  <SelectItem value="rebase">
                    {m(PULL_REQUEST_MERGE_METHOD_LABELS.rebase)}
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        </>
      )}
    </SettingsSection>
  );
}

/** One machine's wish, so it shows only while the settings are for one of several. */
function NewThreadsStartHereRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, targets } = useSettingsScope();
  const { environments } = useEnvironments();
  const gt = useGT();
  const checked = useScopedSettings((settings) => settings.newThreadsStartHere);
  const updateSettings = useUpdateScopedSettings();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const isOneMachine = new Set(targets.map((target) => target.environmentId)).size === 1;
  if (isProjectScope || !isOneMachine || (environments.length < 2 && !checked)) return null;
  return (
    <SettingsRow
      serverScoped
      settingKeys={["newThreadsStartHere"]}
      {...searchableSetting("new-threads-start-here")}
      description={gt`Every app connected to this machine starts new threads on it, if it has the project. A machine you pick yourself always wins. Off: each app prefers the machine it runs on.`}
      control={
        <Switch
          aria-label={gt`New threads start here`}
          checked={checked}
          onCheckedChange={(enabled) => updateSettings({ newThreadsStartHere: enabled })}
        />
      }
    />
  );
}

/** Machines differ in what they link to, so this asks for one machine, and only where it has a link. */
function WorkersStartOnRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, targets } = useSettingsScope();
  const gt = useGT();
  const chosen = useScopedSettings((settings) => settings.workerEnvironmentId);
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["workerEnvironmentId"]);
  const overrides = useScopedSettings((settings) => settings.projectSettingsOverrides);
  const weights = useScopedSettings((settings) => settings.workerEnvironmentWeights);
  const picks = new Set([
    chosen,
    ...Object.values(overrides).map((project) => project.workerEnvironmentId),
  ]);
  const picksBest = picks.has(BEST_WORKER_ENVIRONMENT_ID);
  const paused = useScopedSettings((settings) => settings.workerEnvironmentPaused);
  const environmentIds = new Set(targets.map((target) => target.environmentId));
  const environmentId = environmentIds.size === 1 ? targets[0]!.environmentId : null;
  const machines = useLinkedEnvironments(environmentId, chosen ?? undefined);
  if (environmentId === null || (machines.size === 0 && chosen === null)) return null;
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const nameOf = (value: string) =>
    value === THIS_MACHINE
      ? gt`This machine`
      : value === BEST_WORKER_ENVIRONMENT_ID
        ? gt`The one with the most room`
        : (machines.get(value as EnvironmentId) ?? gt`A machine that is no longer linked`);
  return (
    <SettingsRow
      serverScoped
      settingKeys={["workerEnvironmentId"]}
      mixed={mixed}
      {...searchableSetting("workers-start-on")}
      description={
        isProjectScope
          ? gt`Where tasks that agents in this project delegate start, unless the agent names a machine.`
          : gt`Where tasks that agents delegate start, unless the agent names a machine. If that machine is unreachable, they start here. Projects can override it.`
      }
      resetAction={
        !isProjectScope && chosen !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset where workers start to this machine`}
            onClick={() => updateSettings({ workerEnvironmentId: null })}
          />
        ) : null
      }
      control={
        <Select
          value={mixed ? null : (chosen ?? THIS_MACHINE)}
          onValueChange={(value) => {
            if (value !== null)
              updateSettings({
                workerEnvironmentId: value === THIS_MACHINE ? null : (value as EnvironmentId),
              });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Workers start on`}>
            <SelectValue>
              {(value: string | null) =>
                value === null
                  ? gt({ context: "values differ across targets" })`Mixed`
                  : nameOf(value)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={THIS_MACHINE}>{nameOf(THIS_MACHINE)}</SelectItem>
            <SelectItem value={BEST_WORKER_ENVIRONMENT_ID}>
              {nameOf(BEST_WORKER_ENVIRONMENT_ID)}
            </SelectItem>
            {[...machines].map(([id, label]) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    >
      {isProjectScope || mixed ? null : (
        <>
          {[...machines].map(([id, label]) =>
            paused[id] === undefined ? null : (
              <p key={id} className="mt-3 text-sm text-warning-foreground">
                {gt`${{ machine: label }} takes no new tasks for now: ${{ reason: paused[id] }}`}
              </p>
            ),
          )}
          {picksBest ? <WorkerMachines machines={machines} /> : null}
          {[...machines].map(([id, label]) =>
            picks.has(id) || (picksBest && (weights[id] ?? 0) > 0) ? (
              <WorkerMachineNotes key={`${environmentId}:${id}`} machineId={id} label={label} />
            ) : null,
          )}
        </>
      )}
    </SettingsRow>
  );
}

const WORKER_PREFERENCES = [
  { value: 0, label: msg("Not used") },
  { value: 100, label: msg("Prefer") },
  { value: 50, label: msg({ context: "load balancing preference" })`Normal` },
  { value: 25, label: msg("Less often") },
] as const;

/** The linked machines the one with the most room may be; none until someone clears it. */
function WorkerMachines({ machines }: { machines: ReadonlyMap<EnvironmentId, string> }) {
  const gt = useGT();
  const m = useMessages();
  const weights = useScopedSettings((settings) => settings.workerEnvironmentWeights);
  const updateSettings = useUpdateScopedSettings();
  const items = WORKER_PREFERENCES.map((entry) => ({ ...entry, label: m(entry.label) }));
  return (
    <div className="mt-3 space-y-2">
      <p className="text-xs text-muted-foreground">
        <T>
          Tasks also start on these machines, if they have the repository. This machine always takes
          part.
        </T>
      </p>
      {[...machines].map(([id, label]) => (
        <div key={id} className="flex items-center justify-between gap-3">
          <span dir="auto" className="min-w-0 flex-1 truncate text-sm">
            {label}
          </span>
          <div className="w-32 shrink-0">
            <Select
              items={items}
              value={weights[id] ?? 0}
              onValueChange={(value) => {
                if (value !== null)
                  updateSettings({ workerEnvironmentWeights: { ...weights, [id]: value } });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Tasks on ${{ machine: label }}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      ))}
    </div>
  );
}

/** What a small model reads before a task that nobody sent there by name goes, and what goes along. */
function WorkerMachineNotes({ machineId, label }: { machineId: EnvironmentId; label: string }) {
  const gt = useGT();
  return (
    <>
      <WorkerMachineNote
        setting="workerEnvironmentNotes"
        machineId={machineId}
        title={gt`${{ machine: label }}: what it has and what it lacks`}
        placeholder={gt`It has: these repositories, Linux, Node. It lacks: a browser, my sign-ins, the notes on this machine.`}
        description={gt`With this text a small model checks each task first, and one that needs something else starts on this machine. A task that an agent sends to a machine by name is not checked.`}
      />
      <WorkerMachineNote
        setting="workerEnvironmentTaskNotes"
        machineId={machineId}
        title={gt`${{ machine: label }}: note for tasks sent there`}
        placeholder={gt`Push a branch and put everything else into your report.`}
        description={gt`Added to each task that starts there without an agent naming the machine.`}
      />
    </>
  );
}

function WorkerMachineNote({
  setting,
  machineId,
  title,
  placeholder,
  description,
}: {
  setting: "workerEnvironmentNotes" | "workerEnvironmentTaskNotes";
  machineId: EnvironmentId;
  title: string;
  placeholder: string;
  description: string;
}) {
  const notes = useScopedSettings((settings) => settings[setting]);
  const updateSettings = useUpdateScopedSettings();
  const note = notes[machineId] ?? "";
  return (
    <div className="mt-3 max-w-2xl space-y-1.5 pb-3.5">
      <p className="text-sm">{title}</p>
      <Textarea
        key={note}
        aria-label={title}
        rows={4}
        maxLength={WORKER_ENVIRONMENT_NOTE_MAX_CHARS}
        defaultValue={note}
        placeholder={placeholder}
        onBlur={(event) => {
          const value = event.target.value.trim();
          if (value === note) return;
          // An empty text is as good as none.
          const changed = { ...notes, [machineId]: value };
          updateSettings(
            setting === "workerEnvironmentNotes"
              ? { workerEnvironmentNotes: changed }
              : { workerEnvironmentTaskNotes: changed },
          );
        }}
      />
      <p className="text-xs text-muted-foreground">{description}</p>
    </div>
  );
}

export function WorktreeSubmodulesRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, target, connectedEnvironments } = useSettingsScope();
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedSubmodules = useScopedSettingsMixed(["worktreeSubmodules"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const unavailable = connectedEnvironments.length === 0;
  const effective = target
    ? resolveProjectSettings(target.settings, null, null, null).settings
    : null;

  return (
    <SettingsRow
      serverScoped
      settingKeys={["worktreeSubmodules"]}
      mixed={mixedSubmodules}
      {...searchableSetting("worktree-submodules")}
      description={
        isProjectScope
          ? gt`How new worktrees in this project populate git submodules.`
          : gt`How new worktrees populate git submodules. Projects and their t3.json can override it.`
      }
      resetAction={
        !isProjectScope && settings.worktreeSubmodules !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset worktree submodules to default`}
            onClick={() => updateSettings({ worktreeSubmodules: null })}
          />
        ) : null
      }
      control={
        <Select
          value={mixedSubmodules ? null : (effective?.worktreeSubmodules ?? null)}
          onValueChange={(value) => {
            if (isWorktreeSubmodules(value)) updateSettings({ worktreeSubmodules: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Worktree submodules`}>
            <SelectValue>
              {(value: string | null) =>
                isWorktreeSubmodules(value)
                  ? m(WORKTREE_SUBMODULES_LABELS[value])
                  : unavailable
                    ? gt({ context: "setting value cannot be read" })`Unavailable`
                    : gt({ context: "values differ across targets" })`Mixed`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {WORKTREE_SUBMODULES_OPTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {m(WORKTREE_SUBMODULES_LABELS[option])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
