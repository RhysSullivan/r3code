import { useAtomValue } from "@effect/atom-react";
import type { createTopicProjectAtoms } from "@t3tools/client-runtime/state/topic-projects";
import { useEffect } from "react";

type Projects = ReturnType<typeof createTopicProjectAtoms>;

/** Keeps the cached projects current while `visible`: on return, on foreground, on connecting. */
export function useProjectsCurrent(
  projects: Pick<
    Projects,
    | "knownProjectMachinesAtom"
    | "connectedProjectMachinesAtom"
    | "restoreProjectsOf"
    | "keepProjectsCurrent"
  >,
  visible: boolean,
) {
  const { restoreProjectsOf, keepProjectsCurrent } = projects;
  const known = useAtomValue(projects.knownProjectMachinesAtom);
  const connected = useAtomValue(projects.connectedProjectMachinesAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads what machines that are away last said from this phone's storage
  useEffect(() => {
    if (visible) restoreProjectsOf(known);
  }, [restoreProjectsOf, known, visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the projects from the connected machines when the list comes back on screen
  useEffect(
    () => (visible ? keepProjectsCurrent(connected) : undefined),
    [keepProjectsCurrent, connected, visible],
  );
}
