import { useNavigation } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { useEnvironmentScope } from "../../../state/session";
import { TopicProjectRows } from "../../topicProjects/TopicProjectRows";
import type { TopicProjectScroller } from "../../topicProjects/useTopicProjectDrag";
import { useTopicProjectHosts } from "../../topicProjects/useTopicProjects";
import { SectionAction, SectionTitle } from "./SectionTitle";

/** Every project across folders and machines, at the head of the sidebar. */
export function ProjectsSection(props: {
  readonly isFolded: boolean;
  readonly onToggle: () => void;
  readonly scroller: TopicProjectScroller;
  /** The list row of the open thread, or null beside none. */
  readonly selectedThreadKey: string | null;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const mainHost = useTopicProjectHosts()[0]?.environmentId ?? null;
  const canCreate = useEnvironmentScope(mainHost, AuthOrchestrationOperateScope);
  if (mainHost === null) return null;
  return (
    <View testID="projects-section" className={props.isFolded ? undefined : "pb-2"}>
      <SectionTitle
        expanded={!props.isFolded}
        onToggle={props.onToggle}
        action={
          canCreate ? (
            <SectionAction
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
      </SectionTitle>
      {props.isFolded ? null : (
        <TopicProjectRows
          pane="sidebar"
          scroller={props.scroller}
          selectedThreadKey={props.selectedThreadKey}
          onOpenThread={props.onOpenThread}
        />
      )}
    </View>
  );
}
