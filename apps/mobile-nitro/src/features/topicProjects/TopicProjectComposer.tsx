import { useAtomValue } from "@effect/atom-react";
import {
  type TopicProjectTarget,
  topicProjectDraftKey,
} from "@t3tools/client-runtime/topic-project-details";
import type { NewChatFailure } from "@t3tools/client-runtime/state/project-chat";
import { topicProjectWorkspace } from "@t3tools/client-runtime/topic-project-model";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text } from "nitro-ui-renderer";
import { useLayoutEffect } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import type { DraftAttachment } from "../../state/composerAttachments.ts";
import { defaultNewThreadModel } from "../../state/newChat.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { projectChatDraftAtom } from "../../state/projectChatDraft.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  clearComposerSettings,
  composerSettingsAtom,
  environmentProjects,
  environmentThreadShells,
} from "../../state/threads.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { alert, dismissKeyboard } from "../../ui/uikit.ts";
import { Composer } from "../thread/Composer.tsx";
import { startProjectChat } from "./startProjectChat.ts";
import { fileProjectCoordinator } from "./topicProjectActions.ts";
import { defaultProjectChatModel } from "./topicProjectModel.ts";
import { projectChatDraftRef } from "./topicProjects.ts";
import { useThreadsById, useTopicProjects } from "./useTopicProjects.ts";

/** The folder the project's main chat starts in, which nothing shows. */
function useProjectWorkspace({ environmentId, slug }: TopicProjectTarget) {
  const topicProject = useTopicProjects().find((project) => project.slug === slug);
  const threadsById = useThreadsById();
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  return topicProjectWorkspace({ environmentId, topicProject, projects, threads, threadsById });
}

/** The app's own chat composer, starting the project's main chat. */
export function TopicProjectComposer(props: {
  readonly target: TopicProjectTarget;
  readonly name: string;
}) {
  const { environmentId } = props.target;
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const bottomInset = useBottomInset();
  const workspace = useProjectWorkspace(props.target);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const lastModel = useAtomValue(preferencesAtom, ({ lastModelSelection }) => lastModelSelection);
  const threadRef = projectChatDraftRef(props.target);
  const { threadId } = threadRef;
  const defaultModel = defaultProjectChatModel(config, workspace, lastModel);
  const projectId = workspace?.id ?? null;
  // Selections are built anew on each render, and the composer reads this atom.
  const modelKey = JSON.stringify(defaultModel);
  useLayoutEffect(() => {
    appAtomRegistry.set(projectChatDraftAtom, {
      threadId,
      projectId,
      modelSelection: JSON.parse(modelKey),
    });
    return () => {
      if (appAtomRegistry.get(projectChatDraftAtom)?.threadId === threadId) {
        appAtomRegistry.set(projectChatDraftAtom, null);
      }
    };
  }, [threadId, projectId, modelKey]);

  if (defaultModel === null) {
    return config === null ? null : (
      <Text
        fontSize={size("footnote")}
        color={theme.muted}
        layout={{
          paddingLeft: rem(1.25),
          paddingRight: rem(1.25),
          paddingTop: 12,
          paddingBottom: Math.max(bottomInset, 12),
        }}
      >
        {m(msg("No available models"))}
      </Text>
    );
  }

  const failureText: Record<NewChatFailure, string> = {
    "no-workspace": m(
      msg("The machine could not prepare this chat. Check its connection and try again."),
    ),
    "read-only": m(msg("Your access to this environment is read-only.")),
    "not-saved": m(msg("The message could not be saved on this device. Try again.")),
  };
  const send = async (
    text: string,
    attachments: ReadonlyArray<DraftAttachment>,
    context: OrchestrationMessageContext | undefined,
  ): Promise<string | null> => {
    const picked = appAtomRegistry.get(composerSettingsAtom(threadRef));
    const modelSelection = picked.modelSelection ?? defaultModel;
    let filed = false;
    const result = await startProjectChat({
      environmentId,
      workspace,
      text,
      attachments,
      context,
      modelSelection,
      ordinaryModelSelection:
        picked.modelSelection ??
        defaultNewThreadModel(config, workspace, lastModel) ??
        modelSelection,
      runtimeMode: picked.runtimeMode,
      fileAsCoordinator: async (thread) =>
        (filed = await fileProjectCoordinator(thread, props.target.slug)),
    });
    if (result.failure !== null) {
      return failureText[result.failure];
    }
    if (picked.modelSelection) void savePreferences({ lastModelSelection: picked.modelSelection });
    clearComposerSettings(threadRef);
    // The stack holds the replace while the draft's editor keeps the keyboard up.
    dismissKeyboard();
    navigation.replace("Thread", { ...result.threadRef, title: result.title, subtitle: "" });
    if (!filed) {
      alert(
        m(msg`Not in ${{ project: props.name }} yet`),
        m(
          msg(
            "The chat opened outside the project. Touch and hold it in the thread list to move it.",
          ),
        ),
      );
    }
    return null;
  };
  return (
    <Composer
      key={topicProjectDraftKey(environmentId, props.target.slug)}
      threadRef={threadRef}
      bottomInset={bottomInset}
      placeholder={m(msg`New chat in ${{ project: props.name }}…`)}
      onSend={send}
    />
  );
}
