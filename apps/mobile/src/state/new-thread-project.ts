import {
  environmentsForNewThreads,
  projectHasReadyProvider,
  resolveNewThreadProject,
} from "@t3tools/client-runtime/state/new-thread-project";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";

import { appAtomRegistry } from "./atom-registry";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { readMobileProjectGroupingSettings } from "./project-grouping";
import { environmentProjects } from "./projects";
import { environmentServerConfigsAtom } from "./server";
import { readEnvironmentScope } from "./session";

/** The machines that ask for new threads and can take one from this phone. */
export const readEnvironmentsForNewThreads = () =>
  environmentsForNewThreads(
    appAtomRegistry.get(connectedEnvironmentIdsAtom),
    appAtomRegistry.get(environmentServerConfigsAtom),
    (id) => readEnvironmentScope(id, AuthOrchestrationOperateScope),
  );

/** Where a new thread opens when the user named `project` but not a machine. */
export function readNewThreadProject(
  project: EnvironmentProject,
  picked: EnvironmentId | null = null,
): EnvironmentProject {
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  const connectedIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  return resolveNewThreadProject({
    project,
    projects: appAtomRegistry.get(environmentProjects.projectsAtom),
    settings: readMobileProjectGroupingSettings(),
    startOn: readEnvironmentsForNewThreads(),
    picked,
    hasReadyProvider: ({ environmentId, id }) =>
      projectHasReadyProvider(
        connectedIds.includes(environmentId) &&
          readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
        configs.get(environmentId),
        id,
      ),
  });
}
