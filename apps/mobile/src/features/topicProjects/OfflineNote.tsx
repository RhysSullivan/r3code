import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import type { LoadedResponsibilities } from "./ResponsibilitySources";
import { useOfflineProjectMachines } from "./useTopicProjects";

/** Says which machines are away, so that nothing from them seems to be gone or up to date. */
export function OfflineNote({
  sources,
}: {
  readonly sources: ReadonlyArray<LoadedResponsibilities>;
}) {
  const gt = useGT();
  return useOfflineProjectMachines().flatMap(({ environmentId, label, isKnown }) => {
    const projects = sources
      .flatMap(({ project }) =>
        project.chatRef.environmentId === environmentId ? [project.name] : [],
      )
      .join(", ");
    // The list of one project is about its own machine alone.
    if (projects === "" && (isKnown || sources.length === 1)) return [];
    return [
      <Text
        key={environmentId}
        testID={`offline-machine:${environmentId}`}
        className="px-1 pt-2 text-sm text-foreground-muted"
      >
        {isKnown
          ? gt`${{ machine: label }} is offline. Shown as last seen: ${{ projects }}.`
          : gt`${{ machine: label }} is offline. Its projects are not shown.`}
      </Text>,
    ];
  });
}
