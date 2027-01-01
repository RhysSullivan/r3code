import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { isProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { resolveReportedProviderEnabled } from "@t3tools/contracts/settings";

import type { EnvironmentProject } from "./models.ts";
import {
  deriveLogicalProjectKeyFromSettings,
  isPickableProjectMember,
  selectGroupDefaultProject,
  type ProjectGroupingSettings,
} from "./projectGrouping.ts";
import { isProviderSnapshotPickerReady } from "./providerInstanceDisplay.ts";

type ProviderSettings = Pick<
  ServerConfig["settings"],
  "providerInstances" | "projectSettingsOverrides"
>;

/**
 * A provider whose first check has not finished. Placeholders report it as not installed, or, for
 * one bundled with the server, without a version.
 */
const isAwaitingFirstCheck = ({ installed, status, version }: ServerProvider) =>
  status === "disabled" || (status === "warning" && (!installed || version === null));

/**
 * Whether the project's machine has a provider that can start a thread. Null while that is
 * unknown: the machine is not connected, or a provider's first check is still pending.
 */
export function projectHasReadyProvider(
  connected: boolean,
  config:
    | {
        readonly providers: ReadonlyArray<ServerProvider>;
        readonly settings?: ProviderSettings | undefined;
        readonly managedPolicy?: ServerConfig["managedPolicy"] | undefined;
      }
    | undefined,
  projectId: ProjectId,
): boolean | null {
  if (!connected || config === undefined) return null;
  const { managedPolicy, providers, settings } = config;
  const usable = providers.filter(
    (provider) =>
      (!isProviderDriverKind(provider.driver) ||
        isManagedDriverAllowed(managedPolicy, provider.driver)) &&
      (settings
        ? resolveReportedProviderEnabled(settings, projectId, provider)
        : provider.enabled) &&
      provider.availability !== "unavailable" &&
      provider.auth.status !== "unauthenticated",
  );
  if (usable.some(isProviderSnapshotPickerReady)) return true;
  return usable.some(isAwaitingFirstCheck) ? null : false;
}

/**
 * The checkout a new thread opens on when nobody picked a machine: `project`, unless its machine
 * has no ready provider and another of the group's `members` is on one that does.
 */
function selectProjectWithProvider<TProject extends EnvironmentProject>(
  project: TProject,
  members: ReadonlyArray<TProject>,
  hasReadyProvider: (project: TProject) => boolean | null,
): TProject {
  if (hasReadyProvider(project) !== false) return project;
  return (
    selectGroupDefaultProject(
      members.filter(
        (member) =>
          member.environmentId !== project.environmentId &&
          isPickableProjectMember(member) &&
          hasReadyProvider(member) === true,
      ),
    ) ?? project
  );
}

/**
 * The connected machines whose settings ask for new threads, in the order given. One where this
 * client `canOperate` nothing is left out: no thread can start there.
 */
export const environmentsForNewThreads = (
  connectedIds: ReadonlyArray<EnvironmentId>,
  configs: ReadonlyMap<
    EnvironmentId,
    { readonly settings?: { readonly newThreadsStartHere?: boolean } }
  >,
  canOperate: (id: EnvironmentId) => boolean,
): ReadonlyArray<EnvironmentId> =>
  connectedIds.filter(
    (id) => configs.get(id)?.settings?.newThreadsStartHere === true && canOperate(id),
  );

/**
 * `project`, or the group's checkout on a machine of `startOn` that can start a thread; then as
 * `selectProjectWithProvider`. A machine the user `picked` by hand for this draft beats `startOn`
 * when it has the project.
 */
export function selectNewThreadProject<TProject extends EnvironmentProject>(
  project: TProject,
  members: ReadonlyArray<TProject>,
  hasReadyProvider: (project: TProject) => boolean | null,
  startOn: ReadonlyArray<EnvironmentId>,
  picked: EnvironmentId | null = null,
): TProject {
  if (startOn.length > 0 && picked !== null) {
    const kept =
      project.environmentId === picked
        ? project
        : selectGroupDefaultProject(
            members.filter(
              (member) => member.environmentId === picked && isPickableProjectMember(member),
            ),
          );
    if (kept) return kept;
  }
  const wanted =
    startOn.length === 0 || startOn.includes(project.environmentId)
      ? undefined
      : selectGroupDefaultProject(
          members.filter(
            (member) =>
              startOn.includes(member.environmentId) &&
              isPickableProjectMember(member) &&
              hasReadyProvider(member) === true,
          ),
        );
  return wanted ?? selectProjectWithProvider(project, members, hasReadyProvider);
}

/** `selectNewThreadProject` over the checkouts `settings` group with `project`. */
export function resolveNewThreadProject<TProject extends EnvironmentProject>(input: {
  readonly project: TProject;
  readonly projects: ReadonlyArray<TProject>;
  readonly settings: ProjectGroupingSettings;
  readonly hasReadyProvider: (project: TProject) => boolean | null;
  /** From `environmentsForNewThreads`. */
  readonly startOn: ReadonlyArray<EnvironmentId>;
  /** The machine the user picked by hand for the draft this opens, if any. */
  readonly picked?: EnvironmentId | null;
}): TProject {
  const { hasReadyProvider, picked = null, project, projects, settings, startOn } = input;
  const stays =
    startOn.length === 0 || (picked === null && startOn.includes(project.environmentId));
  if (stays && hasReadyProvider(project) !== false) return project;
  const groupKey = deriveLogicalProjectKeyFromSettings(project, settings);
  return selectNewThreadProject(
    project,
    projects.filter(
      (candidate) => deriveLogicalProjectKeyFromSettings(candidate, settings) === groupKey,
    ),
    hasReadyProvider,
    startOn,
    picked,
  );
}
