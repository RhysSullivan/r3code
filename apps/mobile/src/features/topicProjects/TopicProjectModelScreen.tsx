import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { groupByProvider } from "../../lib/modelOptions";
import {
  setComposerDraftText,
  updateComposerDraftSettings,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { withRememberedModelOptions } from "../../state/use-model-option-memory";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { useTopicProjectDraft } from "./useTopicProjectDraft";

/** The model picker of the chat being written on a project's page. */
export function TopicProjectModelScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: string; readonly slug: string }>) {
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const navigation = useNavigation();
  const draft = useTopicProjectDraft(environmentId, route.params.slug);
  const { draftKey } = draft;
  const prompt = useComposerDraft(draftKey).text;
  return (
    <ThreadSettingsPickerScreen
      environmentId={environmentId}
      projectId={draft.workspace?.id ?? null}
      cwd={draft.cwd}
      providerGroups={groupByProvider(draft.modelOptions)}
      selectedModel={draft.modelSelection}
      prompt={prompt}
      onPromptChange={(text) => setComposerDraftText(draftKey, text)}
      onSelectModel={(option) => draft.pickModel(option, option.selection.options)}
      restoreSelection={withRememberedModelOptions}
      onUpdateOptionSelections={draft.setModelOptions}
      runtimeMode={draft.runtimeMode}
      onUpdateRuntimeMode={(runtimeMode) => updateComposerDraftSettings(draftKey, { runtimeMode })}
      onClose={() => navigation.goBack()}
    />
  );
}
