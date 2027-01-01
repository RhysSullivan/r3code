import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { chooseLoadBalancedEnvironment } from "@t3tools/shared/loadBalancing";

export type MachineLoad = Pick<
  HostResourcesSnapshot,
  "cpuCount" | "cpuUtilization" | "availableMemoryBytes" | "totalMemoryBytes"
>;

/**
 * The machines with room for a task, the one with the most first, as Auto balance ranks them.
 * `placed` tasks were just sent there and do not show in its load yet: each counts as one busy
 * processor, so tasks started together do not all go to one machine.
 */
export const rankMachines = (
  machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly weight: number;
    readonly load: MachineLoad;
    readonly placed: number;
  }>,
  now: number,
): ReadonlyArray<EnvironmentId> => {
  let left = machines.map(({ environmentId, weight, load, placed }) => ({
    environmentId,
    weight,
    resources: {
      ...load,
      sampledAt: now,
      cpuUtilization:
        load.cpuUtilization === null
          ? null
          : load.cpuUtilization + placed / Math.max(1, load.cpuCount),
    },
  }));
  const ranked: Array<EnvironmentId> = [];
  for (;;) {
    const best = chooseLoadBalancedEnvironment(left, now);
    const chosen = left.find(({ environmentId }) => environmentId === best);
    if (chosen === undefined) return ranked;
    ranked.push(chosen.environmentId);
    left = left.filter((machine) => machine !== chosen);
  }
};
