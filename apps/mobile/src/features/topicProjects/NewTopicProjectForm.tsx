import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  type NewTopicProjectSubmission,
  newTopicProjectSubmission,
} from "@t3tools/client-runtime/topic-projects";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import type { TextInputInstance } from "react-native";

import { AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { uuidv4 } from "../../lib/uuid";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { createTopicProject } from "./topicProjectActions";
import { Field } from "./TopicProjectForm";

/** Names a new project and says what it is for, then opens its captain's chat. */
export function NewTopicProjectForm({
  route,
}: StaticScreenProps<{ readonly environmentId: string }>) {
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const [name, setName] = useState("");
  const [context, setContext] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const contextRef = useRef<TextInputInstance>(null);
  const submissionRef = useRef<NewTopicProjectSubmission | null>(null);
  const inFlightRef = useRef(false);

  const submit = async () => {
    // A second tap can land before the button draws as disabled.
    if (inFlightRef.current) return;
    const submission = newTopicProjectSubmission({ name, context }, submissionRef.current, uuidv4);
    if (submission === null) return;
    submissionRef.current = submission;
    inFlightRef.current = true;
    setSaving(true);
    setError(null);
    const result = await createTopicProject(environmentId, submission);
    if ("error" in result) {
      inFlightRef.current = false;
      setSaving(false);
      setError(result.error);
      return;
    }
    const { coordinatorThreadId, slug } = result.project;
    navigation.goBack();
    if (coordinatorThreadId === null) {
      // A machine from before captains greeted makes the project alone; its page starts the chat.
      navigation.navigate("TopicProject", { environmentId, slug });
    } else {
      selectDetail({
        name: "Thread",
        params: { environmentId: String(environmentId), threadId: String(coordinatorThreadId) },
      });
    }
  };

  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerClassName="gap-4 px-5 pt-4"
      header={
        <SheetHeader
          title={gt`New project`}
          onCancel={() => navigation.goBack()}
          dismissDisabled={saving}
        />
      }
      footer={
        <Button
          fullWidth
          tone="contrast"
          label={gt`Create project`}
          loading={saving}
          disabled={name.trim() === ""}
          onPress={() => void submit()}
        />
      }
    >
      {error ? <ErrorBanner message={error} /> : null}
      <Field label={gt`Name`}>
        <AppTextInput
          testID="new-topic-project-name"
          accessibilityLabel={gt`Name`}
          placeholder={gt`API performance`}
          autoFocus
          editable={!saving}
          maxLength={200}
          returnKeyType="next"
          submitBehavior="submit"
          value={name}
          onChangeText={setName}
          onSubmitEditing={() => contextRef.current?.focus()}
        />
      </Field>
      <Field label={gt`What do you want to work on? (optional)`}>
        <AppTextInput
          ref={contextRef}
          testID="new-topic-project-context"
          accessibilityLabel={gt`What do you want to work on? (optional)`}
          placeholder={gt`Redesign onboarding so more new users finish setup`}
          className="max-h-56 min-h-28"
          style={{ textAlignVertical: "top" }}
          editable={!saving}
          maxLength={PROVIDER_SEND_TURN_MAX_INPUT_CHARS}
          multiline
          value={context}
          onChangeText={setContext}
        />
      </Field>
    </FitSheet>
  );
}
