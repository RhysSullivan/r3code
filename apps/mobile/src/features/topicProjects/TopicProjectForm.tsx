import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import {
  refreshTopicProjects,
  runTopicProjectCommand,
  topicProjectCommands,
  topicProjectErrorMessage,
} from "./topicProjectsApi";

type FormParams = {
  readonly environmentId: string;
  readonly editing: { readonly slug: string; readonly name: string; readonly summary: string };
};

/** Changes the name and description of a project. */
export function TopicProjectForm({ route }: StaticScreenProps<FormParams>) {
  const { editing } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const [name, setName] = useState(editing.name);
  const [summary, setSummary] = useState(editing.summary);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSaving(true);
    setError(null);
    const result = await runTopicProjectCommand(topicProjectCommands.update, environmentId, {
      slug: editing.slug,
      payload: { name: name.trim(), summary: summary.trim() },
    });
    if (result._tag === "Failure") {
      setError(topicProjectErrorMessage(result, m));
      setSaving(false);
      return;
    }
    await refreshTopicProjects([environmentId]);
    if (navigation.isFocused()) navigation.goBack();
  };

  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerClassName="gap-4 px-5 pt-4"
      header={
        <SheetHeader
          title={gt`Edit project`}
          onCancel={() => navigation.goBack()}
          confirm={{
            label: gt`Save`,
            disabled: name.trim() === "",
            loading: saving,
            onPress: () => void submit(),
          }}
        />
      }
    >
      {error ? <ErrorBanner message={error} /> : null}
      <Field label={gt`Name`}>
        <AppTextInput
          testID="topic-project-name"
          accessibilityLabel={gt`Name`}
          maxLength={200}
          value={name}
          onChangeText={setName}
        />
      </Field>
      <Field label={gt`Description`}>
        <AppTextInput
          accessibilityLabel={gt`Description`}
          placeholder={gt`What this project is about`}
          maxLength={2_000}
          multiline
          value={summary}
          onChangeText={setSummary}
        />
      </Field>
    </FitSheet>
  );
}

export function Field(props: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <View className="gap-1.5">
      <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
        {props.label}
      </Text>
      {props.children}
    </View>
  );
}
