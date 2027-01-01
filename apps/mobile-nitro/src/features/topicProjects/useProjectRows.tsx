import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import type { ReactNode } from "react";

import type { DetailRoutes } from "../../routes.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import type { HomePageRow } from "../home/HomePageList.tsx";
import { TopicProjectRows, type TopicProjectRowsProps } from "./TopicProjectRows.tsx";
import {
  useTopicProjectChangesRefresh,
  useTopicProjectHosts,
  useTopicProjectsRefresh,
} from "./useTopicProjects.ts";

/** One row holds them all, because a held project moves between its neighbours. */
const PROJECT_ROWS: ReadonlyArray<HomePageRow> = [{ key: "projects", type: "projects" }];

/** Every project across folders and machines, each with the ones under it. */
export function useProjectRows(input: TopicProjectRowsProps & { readonly isVisible: boolean }) {
  const { isVisible, ...rows } = input;
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const mainHost = useTopicProjectHosts()[0]?.environmentId ?? null;
  const canCreate = useEnvironmentScope(mainHost, AuthOrchestrationOperateScope);
  useTopicProjectsRefresh(isVisible);
  useTopicProjectChangesRefresh();
  return {
    /** Null while no machine has projects, not even an empty list of them. */
    rows: mainHost === null ? null : PROJECT_ROWS,
    renderRow: (): ReactNode => <TopicProjectRows {...rows} />,
    /** Null where the user may not add one. */
    newProject:
      mainHost !== null && canCreate
        ? () => navigation.push("NewTopicProject", { environmentId: mainHost })
        : null,
  };
}
