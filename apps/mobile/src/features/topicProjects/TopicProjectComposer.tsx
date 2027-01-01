import { useNavigation } from "@react-navigation/native";
import { ProjectId, ThreadId, type MessageId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import type { UsageLimitsReport } from "@t3tools/contracts/providerUsageLimits";
import { threadContextsOutsideEnvironment } from "@t3tools/shared/composerContextReferences";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Keyboard, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { composerContextSendBlockReason } from "../../lib/composerContext";
import { abortComposerDraftOperations } from "../../state/composerDraftOperations";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useProjectHasThreads } from "../../state/project-has-threads";
import { useComposerAttachmentActions } from "../../state/use-composer-attachment-actions";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  removeComposerDraftAttachment,
  scheduleUnusedComposerAttachmentCleanup,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ComposerUsageLimits } from "../threads/ComposerUsageLimits";
import { draftThreadShell } from "../threads/draft-thread-shell";
import { ThreadComposer } from "../threads/ThreadComposer";
import { startNewChat, type NewChatFailure } from "./startNewChat";
import { fileProjectCoordinator } from "./topicProjectActions";
import type { TopicProjectTarget } from "./topicProjects";
import { useTopicProjectDraft } from "./useTopicProjectDraft";
import { useTopicProjectHosts } from "./useTopicProjects";

// Stands in until the first send opens the machine's scratch folder.
const NO_WORKSPACE = ProjectId.make("no-workspace");

/** The app's own chat composer, starting a chat inside the project. */
export function TopicProjectComposer(props: {
  readonly target: TopicProjectTarget;
  readonly name: string;
  /** Room above the composer for its command menu. */
  readonly menuMaxHeight: number;
}) {
  const { environmentId, slug } = props.target;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const runtime = useRemoteEnvironmentRuntime(environmentId);
  const host = useTopicProjectHosts().find((entry) => entry.environmentId === environmentId);
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  const draft = useTopicProjectDraft(environmentId, slug);
  const { draftKey, modelSelection, serverConfig, workspace } = draft;
  const workspaceHasThreads = useProjectHasThreads(workspace);
  const [metadata, setMetadata] = useState(makeTurnCommandMetadata);
  const [sending, setSending] = useState(false);
  const [usageLimits, setUsageLimits] = useState<UsageLimitsReport | null>(null);
  const attachmentActions = useComposerAttachmentActions({
    draftKey,
    serverConfig,
    locked: sending,
  });
  if (modelSelection === null) {
    return serverConfig === null ? null : (
      <Text
        className="px-5 pt-3 text-sm text-foreground-muted"
        style={{ paddingBottom: Math.max(insets.bottom, 12) }}
      >
        {gt`No available models`}
      </Text>
    );
  }

  const alertFailure = (failure: NewChatFailure) =>
    Dialog.alert(
      gt`Message not sent`,
      failure === "read-only"
        ? gt`Your access to this environment is read-only.`
        : failure === "no-workspace"
          ? gt`The machine could not prepare this chat. Check its connection and try again.`
          : gt`The message could not be saved on this device. Try again.`,
    );

  const send = async (): Promise<MessageId | null> => {
    const content = getComposerDraftSnapshot(draftKey);
    if (content.attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      Dialog.alert(
        gt`Too many attachments`,
        gt`Remove attachments until there are at most ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }}.`,
      );
      return null;
    }
    const contextBlock = composerContextSendBlockReason(content.context, m);
    if (contextBlock) {
      Dialog.alert(gt`Too much context`, contextBlock);
      return null;
    }
    const stranded = threadContextsOutsideEnvironment({
      text: content.text,
      records: content.context?.records ?? [],
      environmentId,
      linkedEnvironments,
    })[0];
    if (stranded) {
      Dialog.alert(
        gt`Attached thread unavailable`,
        gt`"${{ title: stranded.title }}" is on another machine. Remove it from the message to send.`,
      );
      return null;
    }
    let filed = false;
    const result = await startNewChat({
      environmentId,
      workspace,
      workspaceHasThreads,
      draft: content,
      modelSelection,
      ordinaryModelSelection: draft.ordinaryModelSelection ?? modelSelection,
      metadata: { ...metadata, createdAt: new Date().toISOString() },
      fileAsCoordinator: async (thread) => (filed = await fileProjectCoordinator(thread, slug)),
    });
    if (result.kind === "failed") {
      alertFailure(result.failure);
      return null;
    }
    // The queued message owns the attachments now; the sweep keeps the files it still needs.
    abortComposerDraftOperations(draftKey);
    clearComposerDraftContent(draftKey, {
      clearModelSelection: true,
      deferAttachmentCleanup: true,
    });
    scheduleUnusedComposerAttachmentCleanup(content.attachments);
    setMetadata(makeTurnCommandMetadata());
    Keyboard.dismiss();
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(result.message.environmentId),
        threadId: String(result.message.threadId),
      },
    });
    if (!filed) {
      Dialog.alert(
        gt`Not in ${{ project: props.name }} yet`,
        gt`The chat opened outside the project. Touch and hold it in the thread list to move it.`,
      );
    }
    return result.message.messageId;
  };

  const thread = draftThreadShell(
    {
      environmentId,
      projectId: workspace?.id ?? NO_WORKSPACE,
      threadId: ThreadId.make(metadata.threadId),
      modelSelection,
      runtimeMode: draft.runtimeMode,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      branch: null,
      worktreePath: null,
      createdAt: metadata.createdAt,
    },
    m,
  );
  return (
    <View testID="topic-project-composer">
      {usageLimits ? (
        <View className="px-3 pt-2">
          <ComposerUsageLimits
            report={usageLimits}
            environmentId={environmentId}
            maxHeight={props.menuMaxHeight}
            onClose={() => setUsageLimits(null)}
          />
        </View>
      ) : null}
      <ThreadComposer
        isDraft
        inSheet
        onPresentDraftSettings={() =>
          navigation.navigate("TopicProjectModel", { environmentId, slug })
        }
        onPickDraftModel={(key) => {
          const option = draft.modelOptions.find((candidate) => candidate.key === key);
          if (option) draft.pickModel(option);
        }}
        canOperateThread
        placeholder={gt`New chat in ${{ project: props.name }}…`}
        commandMenuStyle={{ maxHeight: props.menuMaxHeight }}
        bottomInset={keyboardVisible ? 0 : Math.max(insets.bottom, 12)}
        connectionState={runtime?.connectionState ?? "offline"}
        environmentLabel={host?.label ?? null}
        selectedThread={thread}
        hasCompactableConversation={false}
        serverConfig={serverConfig}
        queueCount={0}
        activeThreadBusy={false}
        redirectsApproval={false}
        canStopThread={false}
        environmentId={environmentId}
        projectCwd={draft.cwd}
        interactionLocked={sending}
        draftKey={draftKey}
        followUpBehavior="queue"
        canSteerActiveTurn={false}
        hidden={false}
        onChangeDraftMessage={(text) => setComposerDraftText(draftKey, text)}
        onPickDraftMedia={attachmentActions.onPickDraftMedia}
        onPickDraftFiles={attachmentActions.onPickDraftFiles}
        onNativePasteImages={attachmentActions.onNativePasteImages}
        onNativePasteText={attachmentActions.onNativePasteText}
        onRemoveDraftImage={(id) => removeComposerDraftAttachment(draftKey, id)}
        onStopThread={() => {}}
        onResumeQueue={null}
        onSendMessage={async () => {
          setSending(true);
          return send()
            .catch(() => {
              alertFailure("not-saved");
              return null;
            })
            .finally(() => setSending(false));
        }}
        onShowUsageLimits={setUsageLimits}
        canSwitchProvider
      />
    </View>
  );
}
