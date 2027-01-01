import { msg } from "gt-i18n";
import { createStackNavigator } from "nitro-ui-navigation";

import type { MessageResolver } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { NewTopicProjectScreen, TopicProjectFormScreen } from "./TopicProjectForms.tsx";
import {
  TopicProjectDocScreen,
  TopicProjectFilesScreen,
  TopicProjectNoteScreen,
  TopicProjectTextScreen,
} from "./TopicProjectKnowledge.tsx";
import { TopicProjectScreen } from "./TopicProjectScreen.tsx";

const Stack = createStackNavigator<DetailRoutes>();

/** A project's page with everything that opens from it, and the form for a new one. */
export function topicProjectScreens(m: MessageResolver) {
  return (
    <>
      <Stack.Screen
        name="TopicProject"
        component={TopicProjectScreen}
        options={{ title: m(msg("Project")) }}
      />
      <Stack.Screen
        name="TopicProjectText"
        component={TopicProjectTextScreen}
        options={{ title: "" }}
      />
      <Stack.Screen
        name="TopicProjectFiles"
        component={TopicProjectFilesScreen}
        options={{ title: m(msg("Files")) }}
      />
      <Stack.Screen
        name="TopicProjectNote"
        component={TopicProjectNoteScreen}
        options={{ title: m(msg("Add text note")) }}
      />
      <Stack.Screen
        name="TopicProjectDoc"
        component={TopicProjectDocScreen}
        options={{ title: "" }}
      />
      <Stack.Screen
        name="TopicProjectForm"
        component={TopicProjectFormScreen}
        options={{ title: m(msg("Edit project")) }}
      />
      <Stack.Screen
        name="NewTopicProject"
        component={NewTopicProjectScreen}
        options={{ title: m(msg("New project")) }}
      />
    </>
  );
}
