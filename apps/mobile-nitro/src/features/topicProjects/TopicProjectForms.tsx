import { topicProjectErrorMessage } from "@t3tools/client-runtime/topic-project-responses";
import {
  type NewTopicProjectSubmission,
  newTopicProjectSubmission,
} from "@t3tools/client-runtime/topic-projects";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  refreshTopicProjects,
  runTopicProjectCommand,
  topicProjectCommands,
} from "../../state/topicProjects.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { dismissKeyboard } from "../../ui/uikit.ts";
import { FieldRow, Note, SettingsPage } from "../settings/controls.tsx";
import { useGuardedDraft } from "../settings/useGuardedDraft.ts";
import { createTopicProject } from "./topicProjectActions.ts";

const MAX_NAME = 200;
const MAX_SUMMARY = 2_000;

/** Changes the name and description of a project. */
export function TopicProjectFormScreen() {
  const params = useRoute().params as DetailRoutes["TopicProjectForm"];
  const { environmentId, slug } = params;
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { draft, setDraft, leave } = useGuardedDraft({
    key: `topic-project-form:${environmentId}:${slug}`,
    initial: { name: params.name, summary: params.summary },
    changed: ({ name, summary }) => name !== params.name || summary !== params.summary,
    reopen: () => navigation.push("TopicProjectForm", params),
  });
  const [opened] = useState(draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (saving) return;
    dismissKeyboard();
    setSaving(true);
    setError(null);
    const result = await runTopicProjectCommand(topicProjectCommands.update, environmentId, {
      slug,
      payload: { name: draft.name.trim(), summary: draft.summary.trim() },
    });
    if (result._tag === "Failure") {
      setError(topicProjectErrorMessage(result, m));
      setSaving(false);
      return;
    }
    await refreshTopicProjects([environmentId]);
    leave();
  };

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: m(msg("Edit project")) }}
        confirm={{
          label: m(msg("Save")),
          disabled: draft.name.trim() === "",
          busyLabel: saving ? m(msg("Saving…")) : undefined,
          onPress: () => void submit(),
        }}
      />
      <SettingsPage lazy>
        {error === null ? null : (
          <Note key="error" tone="danger">
            {error}
          </Note>
        )}
        <GroupedSection key="name" title={m(msg("Name"))}>
          <FieldRow
            defaultValue={opened.name}
            disabled={saving}
            onChange={(name) =>
              setDraft((current) => ({ ...current, name: name.slice(0, MAX_NAME) }))
            }
          />
        </GroupedSection>
        <GroupedSection key="summary" title={m(msg("Description"))}>
          <FieldRow
            defaultValue={opened.summary}
            placeholder={m(msg("What this project is about"))}
            multiline
            disabled={saving}
            onChange={(summary) =>
              setDraft((current) => ({ ...current, summary: summary.slice(0, MAX_SUMMARY) }))
            }
          />
        </GroupedSection>
      </SettingsPage>
    </View>
  );
}

/** Names a new project and says what it is for, then opens its captain's chat. */
export function NewTopicProjectScreen() {
  const { environmentId } = useRoute().params as DetailRoutes["NewTopicProject"];
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const [name, setName] = useState("");
  const [context, setContext] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submissionRef = useRef<NewTopicProjectSubmission | null>(null);
  const inFlightRef = useRef(false);

  const submit = async () => {
    // A second tap can land before the button draws as disabled.
    if (inFlightRef.current) return;
    const submission = newTopicProjectSubmission(
      { name, context },
      submissionRef.current,
      randomUUID,
    );
    if (submission === null) return;
    submissionRef.current = submission;
    inFlightRef.current = true;
    dismissKeyboard();
    setSaving(true);
    setError(null);
    const result = await createTopicProject(environmentId, submission);
    if ("error" in result) {
      inFlightRef.current = false;
      setSaving(false);
      setError(result.error);
      return;
    }
    if (!navigation.isFocused()) return;
    const { coordinatorThreadId, slug } = result.project;
    if (coordinatorThreadId === null) {
      // A machine from before captains greeted makes the project alone; its page starts the chat.
      navigation.replace("TopicProject", { environmentId, slug });
    } else {
      navigation.replace("Thread", {
        environmentId,
        threadId: coordinatorThreadId,
        title: result.project.name,
        subtitle: "",
      });
    }
  };

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar itemStyle="standard" title={{ text: m(msg("New project")) }} />
      <SettingsPage lazy>
        {error === null ? null : (
          <Note key="error" tone="danger">
            {error}
          </Note>
        )}
        <GroupedSection key="name" title={m(msg("Name"))}>
          <FieldRow
            defaultValue=""
            placeholder={m(msg("API performance"))}
            autoFocus
            disabled={saving}
            onChange={(next) => setName(next.slice(0, MAX_NAME))}
          />
        </GroupedSection>
        <GroupedSection key="context" title={m(msg("What do you want to work on? (optional)"))}>
          <FieldRow
            defaultValue=""
            placeholder={m(msg("Redesign onboarding so more new users finish setup"))}
            multiline
            disabled={saving}
            onChange={(next) => setContext(next.slice(0, PROVIDER_SEND_TURN_MAX_INPUT_CHARS))}
          />
        </GroupedSection>
        <Button
          key="create"
          fullWidth
          tone="contrast"
          label={saving ? m(msg("Creating…")) : m(msg("Create project"))}
          disabled={saving || name.trim() === ""}
          onPress={() => void submit()}
        />
      </SettingsPage>
    </View>
  );
}
