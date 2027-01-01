import { useAtomValue } from "@effect/atom-react";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { createModelSelection, normalizeSelectionOptions } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { type RefObject, useRef, useState } from "react";

import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerDraftHasNonPromptContent,
  DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useTheme } from "../../hooks/useTheme";
import type { ShortcutMatchContext } from "../../keybindings";
import { discardComposerDraftContent } from "../../lib/discardComposerDraft";
import type { TerminalContextDraft } from "../../lib/terminalContext";
import { useCanEditTopicProjects } from "../../lib/topicProjects";
import { newThreadId } from "../../lib/utils";
import { resolveAppModelSelectionForInstance } from "../../modelSelection";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { primaryServerKeybindingsAtom, providersIgnoringCheckedAtAtom } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { formatOutgoingPrompt, snapshotComposerSend } from "../ChatView.logic";
import {
  ChatComposer,
  type ChatComposerHandle,
  type ChatComposerProps,
} from "../chat/ChatComposer";
import { environmentFileUploadLimit } from "../chat/composerAttachmentFiles";
import { ComposerSurface } from "../chat/ComposerSurface";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { holdComposerSend } from "../chat/preparingComposerImages";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { resolveTopicProjectModel, resolveTopicProjectWorkspace } from "./topicProjects.logic";
import { useStartTopicProjectChat } from "./useStartTopicProjectChat";

/** Where a project's unsent message is kept. It has no draft thread, so no list shows it. */
export const topicProjectDraftId = (environmentId: EnvironmentId, slug: string) =>
  DraftId.make(`topic-project:${environmentId}:${slug}`);

// What the chat composer needs only in a thread that already has messages.
const nothing = () => {};
const never = () => false;
const NO_ITEMS: never[] = [];
const NO_PROMPT_HISTORY = { entries: [], earlier: null };
const readNoPromptHistory = () => NO_PROMPT_HISTORY;
const allowEveryModel = () => null;
const UNSTARTED_THREAD = {
  activeThread: undefined,
  activeThreadRuns: NO_ITEMS,
  readPromptHistory: readNoPromptHistory,
  phase: "disconnected",
  canInterrupt: false,
  canResume: false,
  canSteer: false,
  isPreparingWorktree: false,
  bannerItems: NO_ITEMS,
  resumeCompactionTokens: null,
  keepFullHistory: false,
  onToggleKeepFullHistory: nothing,
  activePendingApproval: null,
  pendingApprovals: NO_ITEMS,
  onHeldRequestIdsChange: nothing,
  pendingUserInputs: NO_ITEMS,
  activePendingIsResponding: false,
  respondingRequestIds: NO_ITEMS,
  lockedProvider: null,
  activeThreadModelSelection: undefined,
  compactThreadUnavailable: true,
  compactDisabled: true,
  terminalOpen: false,
  pullRequestProjectId: null,
  pullRequestRepository: null,
  threadPullRequests: undefined,
  onComposerOverlayHeightChange: nothing,
  onPageScrollKeyDown: never,
  onPageScrollKeyUp: nothing,
  onPageScrollRelease: nothing,
  editingQueuedAttachments: null,
  onRemoveEditingQueuedAttachment: nothing,
  onCompactContext: nothing,
  onSteerNextQueuedMessage: never,
  threadOwesWork: never,
  onPromptEdit: nothing,
  onResume: nothing,
  onInterrupt: nothing,
  onSelectActivePendingUserInputOption: never,
  onAdvanceActivePendingUserInput: nothing,
  onDismissActivePendingUserInput: nothing,
  onPreviousActivePendingUserInputQuestion: nothing,
  onChangeActivePendingUserInputCustomAnswer: nothing,
  onFileOpen: nothing,
} satisfies Partial<ChatComposerProps>;

/** The chat composer, for the first message of a project's main chat. */
export function TopicProjectComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly slug: string;
  readonly repos: ReadonlyArray<string>;
  readonly projectThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly starting: boolean;
  readonly onStartingChange: (starting: boolean) => void;
  readonly composerRef: RefObject<ChatComposerHandle | null>;
}) {
  const { environmentId, slug, starting, onStartingChange, composerRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const draftId = topicProjectDraftId(environmentId, slug);
  // The next chat's own id: a key secured while writing is stored under the thread that uses it.
  const [threadId, setThreadId] = useState(newThreadId);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const promptRef = useRef("");
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);

  const canEdit = useCanEditTopicProjects(environmentId);
  const environment = useEnvironment(environmentId);
  const connection = Option.getOrNull(usePreparedConnection(environmentId));
  const serverConfig = environment?.serverConfig ?? null;
  const { maxFileAttachmentBytes, indirectRoute } = environmentFileUploadLimit(
    serverConfig,
    connection,
  );
  const settings = useEnvironmentSettings(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const environmentProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const { resolvedTheme } = useTheme();
  const stickyModel = useComposerDraftStore((store) =>
    store.stickyActiveProvider === null
      ? null
      : (store.stickyModelSelectionByProvider[store.stickyActiveProvider] ?? null),
  );
  const pickedRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(draftId)?.runtimeMode ?? null,
  );
  const nowMinute = useNowMinute();
  const startChat = useStartTopicProjectChat();

  const workspaces = useProjects().filter(
    (workspace) => workspace.environmentId === environmentId && workspace.archivedAt == null,
  );
  const workspace = resolveTopicProjectWorkspace({
    repos: props.repos,
    workspaces,
    projectThreads: props.projectThreads,
    environmentThreads: props.environmentThreads,
  });
  const cwd = workspace?.workspaceRoot ?? null;
  const providers = resolveProvidersForCwd(environmentProviders, cwd);
  const { defaultRuntimeMode } = resolveProjectSettings(
    settings,
    workspace?.id ?? null,
    workspace ?? undefined,
  ).settings;
  const defaultModel = resolveTopicProjectModel({
    settings,
    providers,
    managedPolicy,
    workspace,
    stickyModel,
    now: Date.parse(nowMinute),
  });

  const focusComposer = useStableCallback(() => composerRef.current?.focusAtEnd());
  const scheduleComposerFocus = useStableCallback(() => {
    window.requestAnimationFrame(focusComposer);
  });
  const showError = useStableCallback((_threadId: unknown, error: string | null) => {
    if (error === null) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not start the chat`,
        description: error,
      }),
    );
  });
  const selectModel = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      model: string,
      options?: { readonly focusComposer?: boolean },
    ) => {
      const slugForInstance = resolveAppModelSelectionForInstance(
        instanceId,
        settings,
        providers,
        model,
        { preserveUnavailableSelection: true },
      );
      if (slugForInstance) {
        const store = useComposerDraftStore.getState();
        const provider = providers.find((candidate) => candidate.instanceId === instanceId);
        const selection = normalizeSelectionOptions(
          createModelSelection(
            instanceId,
            slugForInstance,
            store.stickyOptionsByModelByProvider[instanceId]?.[slugForInstance],
          ),
          provider?.driver,
          provider?.models.find((candidate) => candidate.slug === slugForInstance)?.capabilities,
        );
        store.setModelSelection(draftId, selection, { explicit: true, replaceOptions: true });
        store.setStickyModelSelection(selection);
      }
      if (options?.focusComposer !== false) scheduleComposerFocus();
    },
  );
  const selectRuntimeMode = useStableCallback<
    Parameters<ChatComposerProps["handleRuntimeModeChange"]>,
    void
  >((mode) => {
    useComposerDraftStore.getState().setRuntimeMode(draftId, mode);
    scheduleComposerFocus();
  });
  const openProviderSetup = useStableCallback((instanceId: ProviderInstanceId) => {
    void navigate({ to: "/settings/providers", search: { environmentId, instanceId } });
  });
  const expandImage = useStableCallback((preview: ExpandedImagePreview) =>
    openExpandedImagePreview(draftId, preview),
  );
  const getShortcutContext = useStableCallback(
    (target: EventTarget | null): ShortcutMatchContext => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      rightPanelOpen: false,
      editableFocus: target instanceof Element && target.closest("[contenteditable]") !== null,
      modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
      composerFocus: document.activeElement?.getAttribute("data-testid") === "composer-editor",
      draftThreadRoute: true,
      turnRunning: false,
      composerEmpty:
        promptRef.current.trim() === "" &&
        !composerDraftHasNonPromptContent(
          useComposerDraftStore.getState().getComposerDraft(draftId),
        ),
      composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
      isWeb: !isElectron,
      isDesktop: isElectron,
    }),
  );

  const send = async () => {
    const context = composerRef.current?.getSendContext();
    if (!context || starting || workspace === null || !context.providerAvailable) return;
    const held = holdComposerSend(draftId);
    if (held && (await held).status === "cancelled") return;
    // Images that were still being prepared have joined the draft by now.
    const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
    const contents = { ...context, ...draft, prompt: draft?.prompt ?? context.prompt };
    const snapshot = snapshotComposerSend({
      ...contents,
      sendableTerminalContexts: contents.terminalContexts,
      replyTo: null,
    });
    if (snapshot.messageText === "" && snapshot.attachments.length === 0) return;
    const text = formatOutgoingPrompt({
      provider: context.selectedProvider,
      model: context.selectedModel,
      models: context.selectedProviderModels,
      effort: context.selectedPromptEffort,
      text: snapshot.messageText || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
    });
    if (composerRef.current?.validateProviderInput(text) === false) return;
    onStartingChange(true);
    const started = await startChat({
      slug,
      workspace,
      threadId,
      draftId,
      snapshot,
      text,
      modelSelection: context.selectedModelSelection,
      runtimeMode: draft?.runtimeMode ?? null,
    });
    if (started) {
      discardComposerDraftContent(draftId);
      useComposerDraftStore.getState().clearDraftThread(draftId);
    }
    // A failed start can leave a thread behind, so its id is never used twice.
    setThreadId(newThreadId());
    onStartingChange(false);
  };
  const onSend = useStableCallback((event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    void send();
  });

  return (
    <>
      <ComposerSurface.Shell>
        <ComposerSurface.Host
          data-testid="topic-project-composer"
          inert={starting}
          aria-busy={starting}
        >
          <ChatComposer
            {...UNSTARTED_THREAD}
            composerRef={composerRef}
            composerDraftTarget={draftId}
            environmentId={environmentId}
            canOperateThread={canEdit}
            attachmentUploadsCapabilityKnown={serverConfig !== null}
            supportsAttachmentUploads={serverConfig !== null}
            supportsQuestionAttachments={serverConfig !== null}
            maxFileAttachmentBytes={maxFileAttachmentBytes}
            indirectUploadRoute={indirectRoute}
            routeKind="draft"
            routeThreadRef={threadRef}
            draftId={null}
            multipleModelSelections={null}
            supportsMultipleModels={false}
            onMultipleModelSelectionsChange={nothing}
            activeThreadId={threadId}
            forceExpandedOnMobile
            projectSelectionRequired={false}
            isSendBusy={starting}
            sendDisabledReason={
              !canEdit
                ? gt`This connection cannot change threads.`
                : workspace === null
                  ? gt`This machine has no folder to work in yet.`
                  : null
            }
            environmentUnavailable={
              environment !== null && environment.connection.phase !== "connected"
                ? { label: environment.label, connection: environment.connection }
                : null
            }
            runtimeMode={pickedRuntimeMode ?? defaultRuntimeMode}
            defaultRuntimeMode={defaultRuntimeMode}
            providerStatuses={providers as ServerProvider[]}
            providerCatalogKnown={serverConfig !== null}
            activeProjectDefaultModelSelection={defaultModel}
            activeProjectId={workspace?.id ?? null}
            resolvedTheme={resolvedTheme}
            settings={settings}
            keybindings={keybindings}
            scriptKeybindings={keybindings}
            embedded={false}
            getShortcutContext={getShortcutContext}
            gitCwd={cwd}
            permissionsShownInStrip={false}
            hideStashBadge
            promptRef={promptRef}
            composerImagesRef={composerImagesRef}
            composerFilesRef={composerFilesRef}
            composerTerminalContextsRef={composerTerminalContextsRef}
            onSend={onSend}
            onProviderModelSelect={selectModel}
            onOpenProviderSetup={openProviderSetup}
            getModelDisabledReason={allowEveryModel}
            handleRuntimeModeChange={selectRuntimeMode}
            focusComposer={focusComposer}
            scheduleComposerFocus={scheduleComposerFocus}
            setThreadError={showError}
            onExpandImage={expandImage}
          />
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      <ExpandedImageDialogHost threadKey={draftId} />
    </>
  );
}
