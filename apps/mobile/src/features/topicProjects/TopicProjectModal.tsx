import { useAtomValue } from "@effect/atom-react";
import { useNavigation, usePreventRemove, type StaticScreenProps } from "@react-navigation/native";
import { captainMenuState } from "@t3tools/client-runtime/state/captain";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { TopicProjectDetail } from "@t3tools/contracts/topicProject";
import * as Atom from "effect/reactivity/Atom";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { clearComposerDraft } from "../../state/use-composer-drafts";
import { threadCanArchive } from "../home/threadArchive";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { setThreadCaptain } from "../threads/threadCaptainActions";
import {
  TopicProjectDocView,
  TopicProjectEditor,
  type OpenTopicProjectDoc,
} from "./TopicProjectFile";
import { TopicProjectFiles, TopicProjectNote } from "./TopicProjectKnowledge";
import { TopicProjectScreen } from "./TopicProjectScreen";
import { enableCoordinatorMode, moveThreadToTopicProject } from "./topicProjectActions";
import {
  otherProjectChats,
  resolveProjectCoordinatorThread,
  topicProjectCapacity,
  topicProjectDraftKey,
  topicProjectPreview,
  type TopicProject,
  type TopicProjectTarget,
} from "./topicProjects";
import {
  refreshTopicProjects,
  runTopicProjectCommand,
  topicProjectCommands,
  topicProjectErrorMessage,
} from "./topicProjectsApi";
import { useThreadsById, useTopicProjects } from "./useTopicProjects";

/** What the project screen shows: the project itself, or one of its parts over it. */
type Page =
  | { readonly kind: "project" | "instructions" | "memory" | "files" | "note" }
  | { readonly kind: "doc"; readonly doc: OpenTopicProjectDoc };

const NO_AGENTS_ATOM = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]);

const PROJECT: Page = { kind: "project" };

const parentOf = (page: Page): Page =>
  page.kind === "note" || page.kind === "doc" ? { kind: "files" } : PROJECT;

const readDetail = (environmentId: EnvironmentId, slug: string) =>
  runTopicProjectCommand(topicProjectCommands.get, environmentId, { slug });

type DetailFailure = Extract<Awaited<ReturnType<typeof readDetail>>, { _tag: "Failure" }>;

/** A project's instructions, memory and files, and where its main chat starts. */
export function TopicProjectModal({
  route,
}: StaticScreenProps<{
  readonly environmentId: string;
  readonly slug: string;
  /** The chat it was opened from. */
  readonly from?: { readonly environmentId: string; readonly threadId: string };
}>) {
  const { from, slug } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const target: TopicProjectTarget = { environmentId, slug };
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const project = useTopicProjects().find((candidate) => candidate.slug === slug);
  const threadsById = useThreadsById();
  const coordinator = project && resolveProjectCoordinatorThread(project, threadsById);
  const agents = useAtomValue(
    coordinator
      ? environmentThreadShells.descendantSubagentsAtom({
          environmentId: coordinator.environmentId,
          threadId: coordinator.id,
        })
      : NO_AGENTS_ATOM,
  );
  const chats = project
    ? otherProjectChats(project, threadsById, coordinator, new Set(agents.map(({ id }) => id)))
    : [];
  const isOpenChat = (thread: EnvironmentThreadShell) =>
    from !== undefined &&
    thread.id === from.threadId &&
    thread.environmentId === from.environmentId;
  // A project's only chat stands in for the main one it does not have yet.
  const mainChat = coordinator ?? (chats.length === 1 ? chats[0] : undefined);
  const openMainChat = mainChat && isOpenChat(mainChat) ? mainChat : undefined;
  const canEdit = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [detail, setDetail] = useState<TopicProjectDetail | null>(null);
  const [failure, setFailure] = useState<DetailFailure | null>(null);
  const [page, setPage] = useState<Page>(PROJECT);
  const [dirty, setDirty] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the opened project from its machine
  useEffect(() => {
    let closed = false;
    void readDetail(environmentId, slug).then((result) => {
      if (closed) return;
      if (result._tag === "Success") setDetail(result.value);
      else setFailure(result);
    });
    return () => {
      closed = true;
    };
  }, [environmentId, slug]);
  const reload = async () => {
    const result = await readDetail(environmentId, slug);
    if (result._tag === "Success") {
      setDetail(result.value);
      setFailure(null);
    } else {
      setFailure(result);
    }
  };

  const show = (next: Page) => {
    setDirty(false);
    setPage(next);
  };
  const leave = (proceed: () => void) => {
    if (!dirty) {
      proceed();
      return;
    }
    void Dialog.confirm({
      title: gt`Discard your changes?`,
      message: gt`Text you edited in this project is not saved.`,
      confirmText: gt`Discard`,
      destructive: true,
      onConfirm: proceed,
    });
  };
  const goBack = () => leave(() => show(parentOf(page)));
  // Back inside the project returns to it; only the project itself closes.
  usePreventRemove(page.kind !== "project", ({ data }) => {
    if (data.action.type === "GO_BACK" || data.action.type === "POP") goBack();
    else leave(() => navigation.dispatch(data.action));
  });

  if (page.kind === "doc") {
    return <TopicProjectDocView target={target} doc={page.doc} onBack={goBack} />;
  }
  if (detail !== null) {
    if (page.kind === "instructions") {
      return (
        <TopicProjectEditor
          target={target}
          file="instructions"
          title={gt`Instructions`}
          placeholder={gt`What every chat in this project should know`}
          content={detail.instructions}
          sha256={detail.instructionsSha256}
          editable={canEdit}
          onDirtyChange={setDirty}
          onReload={reload}
          onBack={goBack}
          onSaved={() => show(PROJECT)}
        />
      );
    }
    if (page.kind === "memory") {
      return (
        <TopicProjectEditor
          target={target}
          file="memory"
          title={gt({ context: "tab, what a project remembers" })`Memory`}
          placeholder={gt`Nothing remembered yet. Agents add decisions here, and so can you.`}
          content={detail.memory}
          sha256={detail.memorySha256}
          editable={canEdit}
          onDirtyChange={setDirty}
          onReload={reload}
          onBack={goBack}
          onSaved={() => show(PROJECT)}
        >
          <AccountMemoryToggle
            target={target}
            detail={detail}
            editable={canEdit}
            onDetail={setDetail}
          />
        </TopicProjectEditor>
      );
    }
    if (page.kind === "files") {
      return (
        <TopicProjectFiles
          target={target}
          detail={detail}
          editable={canEdit}
          onOpenDoc={(doc) => show({ kind: "doc", doc })}
          onAddNote={() => show({ kind: "note" })}
          onReload={reload}
          onBack={goBack}
        />
      );
    }
    if (page.kind === "note") {
      return (
        <TopicProjectNote
          target={target}
          docs={detail.docs}
          onDirtyChange={setDirty}
          onReload={reload}
          onBack={goBack}
          onSaved={() => show({ kind: "files" })}
        />
      );
    }
  }

  // The list first: it is what the name and description form refreshes.
  const shown =
    project?.copies.find((copy) => copy.environmentId === environmentId)?.project ?? detail;
  const name = shown?.name ?? slug;
  const removeProject = () =>
    void Dialog.confirm({
      title: gt`Delete ${{ name }}?`,
      message: gt`Its instructions, memory and files move to the trash folder on the machine. Its chats stay.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        const copies = project?.copies.map((copy) => copy.environmentId) ?? [environmentId];
        void Promise.all(
          copies.map((id) => runTopicProjectCommand(topicProjectCommands.remove, id, { slug })),
        ).then(async (results) => {
          await refreshTopicProjects(copies);
          const failed = results.find((result) => result._tag === "Failure");
          if (failed) {
            Dialog.alert(gt`Could not delete the project`, topicProjectErrorMessage(failed, m));
            return;
          }
          clearComposerDraft(topicProjectDraftKey(environmentId, slug));
          if (navigation.isFocused()) navigation.goBack();
        });
      },
    });
  return (
    <TopicProjectScreen
      header={
        <AppBar
          title={name}
          onClose={() => navigation.goBack()}
          guardBack={false}
          hideBottomBorder
          {...(canEdit && shown
            ? {
                menus: [
                  {
                    title: gt`Project actions`,
                    icon: "ellipsis" as const,
                    items: [
                      {
                        id: "edit",
                        title: gt`Edit details`,
                        icon: "pencil",
                        onPress: () =>
                          navigation.navigate("TopicProjectForm", {
                            environmentId,
                            editing: { slug, name: shown.name, summary: shown.summary },
                          }),
                      },
                      ...(openMainChat?.captain
                        ? [
                            {
                              id: "end-coordinator",
                              title: gt`Turn off coordinator mode`,
                              icon: "square.stack.3d.up",
                              disabled: !threadCanArchive(openMainChat.runtime),
                              onPress: () => void setThreadCaptain(openMainChat, false, m),
                            },
                          ]
                        : []),
                      {
                        id: "delete",
                        title: gt`Delete project`,
                        icon: "trash",
                        destructive: true,
                        onPress: removeProject,
                      },
                    ],
                  },
                ],
              }
            : {})}
        />
      }
      {...(canEdit && shown && !coordinator && !from ? { composer: { target, name } } : {})}
    >
      {shown?.summary ? (
        <Text className="text-sm text-foreground-secondary">{shown.summary}</Text>
      ) : null}
      {failure ? <ErrorBanner message={topicProjectErrorMessage(failure, m)} /> : null}
      {openMainChat && project ? (
        <EnableCoordinator thread={openMainChat} project={project} />
      ) : null}
      {detail ? (
        <ProjectKnowledge detail={detail} editable={canEdit} onOpen={(kind) => show({ kind })} />
      ) : failure ? null : (
        <View className="items-center py-8">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      )}
      <ProjectChats
        threads={chats.filter((thread) => !isOpenChat(thread))}
        title={
          coordinator || from ? gt`Other chats` : gt({ context: "tab, a project's chats" })`Chats`
        }
        // Next to a chat, an empty list says nothing.
        showsEmpty={!coordinator && !from}
        editable={canEdit}
      />
    </TopicProjectScreen>
  );
}

/** Lets the chat the page was opened from run the project's work, while it does not yet. */
function EnableCoordinator(props: {
  readonly thread: EnvironmentThreadShell;
  readonly project: TopicProject;
}) {
  const gt = useGT();
  const { project, thread } = props;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const [enabling, setEnabling] = useState(false);
  if (
    !canOperate ||
    captainMenuState(thread, false, true) !== false ||
    // Its machine keeps which chat is the main one in its own copy of the project.
    !project.copies.some((copy) => copy.environmentId === thread.environmentId)
  ) {
    return null;
  }
  // The role comes with a new session, and that would end a running turn.
  const busy = !threadCanArchive(thread.runtime);
  return (
    <ListSection>
      <ListActionRow
        icon="square.stack.3d.up"
        label={gt`Enable coordinator mode`}
        description={
          busy
            ? gt`Available when this chat finishes its turn.`
            : gt`This chat hands work to other threads and messages you only when it matters.`
        }
        disabled={busy}
        loading={enabling}
        onPress={() => {
          setEnabling(true);
          void enableCoordinatorMode(thread, project.slug).finally(() => setEnabling(false));
        }}
      />
    </ListSection>
  );
}

function ProjectKnowledge(props: {
  readonly detail: TopicProjectDetail;
  readonly editable: boolean;
  readonly onOpen: (kind: "instructions" | "memory" | "files") => void;
}) {
  const gt = useGT();
  const { detail } = props;
  const count = detail.docs.length + detail.reports.length;
  const { percent } = topicProjectCapacity(detail.kbStats);
  return (
    <ListSection>
      <ListRow
        icon="text.alignleft"
        label={gt`Instructions`}
        description={
          topicProjectPreview(detail.instructions) ??
          (props.editable ? gt`Add instructions` : gt`No instructions yet`)
        }
        onPress={() => props.onOpen("instructions")}
      />
      <ListRow
        icon={{ ios: "brain", android: "psychology" }}
        label={gt({ context: "tab, what a project remembers" })`Memory`}
        description={topicProjectPreview(detail.memory) ?? gt`No memory yet`}
        onPress={() => props.onOpen("memory")}
      />
      <ListRow
        icon="doc.text"
        label={gt`Files`}
        description={
          count === 0
            ? gt`No files yet`
            : gt`${plural(
                { count },
                { one: part`${{ count }} file`, other: part`${{ count }} files` },
              )}`
        }
        {...(count === 0 ? {} : { detail: gt`${{ percent }}% used` })}
        onPress={() => props.onOpen("files")}
      />
    </ListSection>
  );
}

function AccountMemoryToggle(props: {
  readonly target: TopicProjectTarget;
  readonly detail: TopicProjectDetail;
  readonly editable: boolean;
  readonly onDetail: (detail: TopicProjectDetail) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, slug } = props.target;
  // Shows the pick at once; the project's own value takes over when the machine answers.
  const [picked, setPicked] = useState<boolean | null>(null);
  const change = async (memoryGeneralEnabled: boolean) => {
    setPicked(memoryGeneralEnabled);
    const result = await runTopicProjectCommand(topicProjectCommands.update, environmentId, {
      slug,
      payload: { memoryGeneralEnabled },
    });
    if (result._tag === "Success") props.onDetail(result.value);
    else Dialog.alert(gt`Could not change memory`, topicProjectErrorMessage(result, m));
    setPicked(null);
  };
  return (
    <ListSection>
      <ListToggleRow
        label={gt`Use account memory`}
        description={gt`Chats here can also use what is remembered outside this project.`}
        value={picked ?? props.detail.memoryGeneralEnabled}
        disabled={!props.editable || picked !== null}
        onValueChange={(value) => void change(value)}
      />
    </ListSection>
  );
}

function ProjectChats(props: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly title: string;
  readonly showsEmpty: boolean;
  readonly editable: boolean;
}) {
  const gt = useGT();
  if (props.threads.length === 0 && !props.showsEmpty) return null;
  return props.threads.length === 0 ? (
    <Text className="px-2 text-sm text-foreground-muted">{gt`No chats in this project yet.`}</Text>
  ) : (
    <ListSection title={props.title}>
      {props.threads.map((thread) => (
        <ChatRow
          key={scopedThreadKey(thread.environmentId, thread.id)}
          thread={thread}
          editable={props.editable}
        />
      ))}
    </ListSection>
  );
}

function ChatRow(props: { readonly thread: EnvironmentThreadShell; readonly editable: boolean }) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const [removing, setRemoving] = useState(false);
  const { thread } = props;
  return (
    <View className="flex-row items-center">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={thread.title}
        className="min-h-14 min-w-0 flex-1 justify-center gap-0.5 px-4 py-2 active:bg-subtle"
        onPress={() =>
          selectDetail({
            name: "Thread",
            params: {
              environmentId: String(thread.environmentId),
              threadId: String(thread.id),
            },
          })
        }
      >
        <Text className="text-base" numberOfLines={1}>
          {thread.title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          <RelativeTime timestamp={thread.latestUserMessageAt ?? thread.updatedAt} />
        </Text>
      </Pressable>
      {removing ? (
        <View className="size-11 items-center justify-center">
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        </View>
      ) : props.editable ? (
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={gt`Actions for ${{ title: thread.title }}`}
          actions={[
            {
              id: "remove",
              title: gt`Remove from project`,
              image: "xmark",
              attributes: { destructive: true },
            },
          ]}
          onPressAction={() => {
            setRemoving(true);
            void moveThreadToTopicProject(thread, null).finally(() => setRemoving(false));
          }}
        >
          <View className="size-11 items-center justify-center">
            <SymbolView name="ellipsis" size={16} tintColorClassName="accent-icon-muted" />
          </View>
        </Menu>
      ) : null}
    </View>
  );
}
