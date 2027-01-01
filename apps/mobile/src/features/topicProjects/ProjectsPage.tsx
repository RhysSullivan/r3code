import type { LegendListRef } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react-native";
import { useRef } from "react";

import { useEnvironmentScope } from "../../state/session";
import { HomePageList, type HomePageProps } from "../home/HomePageList";
import { HomePageAction, HomePageTitle } from "../home/HomePageTitle";
import { PROJECTS_ROW } from "../home/sidebar/homePlace";
import { TopicProjectRows } from "./TopicProjectRows";
import { useTopicProjectHosts, useTopicProjectsRefresh } from "./useTopicProjects";

const NO_ROWS = [] as const;
const PROJECT_ROWS = [{ key: PROJECTS_ROW, type: "projects" }];

/** Every project across folders and machines, each with the ones under it. */
export function ProjectsPage(
  props: HomePageProps & {
    /** The list row of the open thread, or null beside none. */
    readonly selectedThreadKey: string | null;
    readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
  },
) {
  const gt = useGT();
  const navigation = useNavigation();
  const { selectedThreadKey, onOpenThread, ...page } = props;
  const listRef = useRef<LegendListRef>(null);
  const mainHost = useTopicProjectHosts()[0]?.environmentId ?? null;
  const canCreate = useEnvironmentScope(mainHost, AuthOrchestrationOperateScope);
  useTopicProjectsRefresh(page.isVisible);
  return (
    <HomePageList
      {...page}
      testID="projects-page"
      page="projects"
      listRef={listRef}
      rows={mainHost === null ? NO_ROWS : PROJECT_ROWS}
      renderRow={() => (
        <TopicProjectRows
          pane={page.pane}
          scroller={{
            listRef,
            topInset: page.insets.top,
            bottomInset: page.insets.bottom,
          }}
          selectedThreadKey={selectedThreadKey}
          onOpenThread={onOpenThread}
        />
      )}
      estimatedRowSize={600}
      header={
        <HomePageTitle
          pane={page.pane}
          action={
            canCreate && mainHost !== null ? (
              <HomePageAction
                pane={page.pane}
                label={gt`New project`}
                testID="topic-project-new"
                onPress={() =>
                  navigation.navigate("NewTopicProjectForm", { environmentId: mainHost })
                }
              />
            ) : null
          }
        >
          {gt({ context: "thread list section, topics that group threads" })`Projects`}
        </HomePageTitle>
      }
      empty={null}
    />
  );
}
