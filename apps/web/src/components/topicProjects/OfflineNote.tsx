import { useGT } from "gt-react";

import { useOfflineProjectMachines } from "../../lib/topicProjects";
import type { LoadedResponsibilities } from "./ResponsibilitySources";

/** Says which machines are away, so that nothing from them seems to be gone or up to date. */
export function OfflineNote({
  sources,
}: {
  readonly sources: ReadonlyArray<LoadedResponsibilities>;
}) {
  const gt = useGT();
  const machines = useOfflineProjectMachines();
  // The panel of one project is about its own machine alone.
  const shown = machines.filter(
    ({ environmentId, isKnown }) =>
      (sources.length > 1 && !isKnown) ||
      sources.some(({ project }) => project.chatRef.environmentId === environmentId),
  );
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 px-4.5 pb-1.5 text-xs text-muted-foreground">
      {shown.map(({ environmentId, label, isKnown }) => {
        const projects = sources
          .flatMap(({ project }) =>
            project.chatRef.environmentId === environmentId ? [project.name] : [],
          )
          .join(", ");
        return (
          <li key={environmentId} data-offline-machine={environmentId}>
            {isKnown
              ? gt`${{ machine: label }} is offline. Shown as last seen: ${{ projects }}.`
              : gt`${{ machine: label }} is offline. Its projects are not shown.`}
          </li>
        );
      })}
    </ul>
  );
}
