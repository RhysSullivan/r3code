import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { captainMenuState } from "@t3tools/client-runtime/state/captain";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  otherProjectChats,
  topicProjectDraftKey,
  topicProjectPreview,
} from "@t3tools/client-runtime/topic-project-details";
import { topicProjectErrorMessage } from "@t3tools/client-runtime/topic-project-responses";
import {
  resolveProjectCoordinatorThread,
  type TopicProject,
  topicProjectCapacity,
} from "@t3tools/client-runtime/topic-projects";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { TopicProjectDetail } from "@t3tools/contracts/topicProject";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { clearComposerDraft } from "../../state/composerDrafts.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import {
  refreshTopicProjects,
  runTopicProjectCommand,
  topicProjectCommands,
} from "../../state/topicProjects.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { KeyboardInset } from "../../ui/KeyboardInset.tsx";
import { type MenuItem, NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { alert, confirm } from "../../ui/uikit.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import { EllipsisMenu } from "../settings/EllipsisMenu.tsx";
import { setThreadCaptain } from "../thread/threadCaptainActions.ts";
import { enableCoordinatorMode, moveThreadToTopicProject } from "./topicProjectActions.ts";
import { TopicProjectComposer } from "./TopicProjectComposer.tsx";
import { useTopicProjectDetail } from "./topicProjectDetail.ts";
import { Loading } from "./TopicProjectKnowledge.tsx";
import { useThreadsById, useTopicProjects } from "./useTopicProjects.ts";

const NO_AGENTS_ATOM = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]);

const refOf = (thread: EnvironmentThreadShell) => scopeThreadRef(thread.environmentId, thread.id);

/** A project's instructions, memory and files, and where its main chat starts. */
export function TopicProjectScreen() {
  const { environmentId, slug, from } = useRoute().params as DetailRoutes["TopicProject"];
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const project = useTopicProjects().find((candidate) => candidate.slug === slug);
  const threadsById = useThreadsById();
  const coordinator = project && resolveProjectCoordinatorThread(project, threadsById);
  const agents = useAtomValue(
    coordinator
      ? environmentThreadShells.descendantSubagentsAtom(refOf(coordinator))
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
  const { detail, failure } = useTopicProjectDetail({ environmentId, slug });

  // The list first: it is what the name and description form refreshes.
  const shown =
    project?.copies.find((copy) => copy.environmentId === environmentId)?.project ?? detail;
  const name = shown?.name ?? slug;
  const removeProject = async () => {
    const confirmed = await confirm({
      title: m(msg`Delete ${{ name }}?`),
      message: m(
        msg(
          "Its instructions, memory and files move to the trash folder on the machine. Its chats stay.",
        ),
      ),
      confirmText: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const copies = project?.copies.map((copy) => copy.environmentId) ?? [environmentId];
    const results = await Promise.all(
      copies.map((id) => runTopicProjectCommand(topicProjectCommands.remove, id, { slug })),
    );
    await refreshTopicProjects(copies);
    const failed = results.find((result) => result._tag === "Failure");
    if (failed?._tag === "Failure") {
      alert(m(msg("Could not delete the project")), topicProjectErrorMessage(failed, m));
      return;
    }
    clearComposerDraft(topicProjectDraftKey(environmentId, slug));
    if (navigation.isFocused()) navigation.goBack();
  };
  const actions: MenuItem[] =
    canEdit && shown
      ? [
          {
            id: "edit",
            title: m(msg("Edit details")),
            icon: "pencil",
            onPress: () =>
              navigation.push("TopicProjectForm", {
                environmentId,
                slug,
                name: shown.name,
                summary: shown.summary,
              }),
          },
          ...(openMainChat?.captain
            ? [
                {
                  id: "end-coordinator",
                  title: m(msg("Turn off coordinator mode")),
                  icon: "square.stack.3d.up",
                  disabled: !threadRuntimeCanArchive(openMainChat.runtime),
                  onPress: () => void setThreadCaptain(refOf(openMainChat), false),
                },
              ]
            : []),
          {
            id: "delete",
            title: m(msg("Delete project")),
            icon: "trash",
            destructive: true,
            onPress: () => void removeProject(),
          },
        ]
      : [];
  const open = (thread: EnvironmentThreadShell) =>
    navigation.replace("Thread", {
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      subtitle: name,
    });
  const otherChats = chats.filter((thread) => !isOpenChat(thread));
  const page = (
    <SettingsPage>
      {shown?.summary ? (
        <Text key="summary" fontSize={size("footnote")} color={theme.secondary} numberOfLines={0}>
          {shown.summary}
        </Text>
      ) : null}
      {failure ? (
        <Note key="failure" tone="danger">
          {topicProjectErrorMessage(failure, m)}
        </Note>
      ) : null}
      {openMainChat && project ? (
        <EnableCoordinator key="coordinator" thread={openMainChat} project={project} />
      ) : null}
      {detail ? (
        <ProjectKnowledge
          key="knowledge"
          detail={detail}
          editable={canEdit}
          onOpen={(kind) =>
            kind === "files"
              ? navigation.push("TopicProjectFiles", { environmentId, slug })
              : navigation.push("TopicProjectText", { environmentId, slug, file: kind })
          }
        />
      ) : failure ? null : (
        <Loading key="loading" />
      )}
      {otherChats.length > 0 ? (
        <GroupedSection
          key="chats"
          title={
            coordinator || from
              ? m(msg("Other chats"))
              : m(msg({ context: "tab, a project's chats" })`Chats`)
          }
        >
          {otherChats.map((thread) => (
            <ChatRow
              key={scopedThreadKey(refOf(thread))}
              thread={thread}
              editable={canEdit}
              onOpen={() => open(thread)}
            />
          ))}
        </GroupedSection>
      ) : // Next to a chat, an empty list says nothing.
      coordinator || from ? null : (
        <Text
          key="no-chats"
          fontSize={size("footnote")}
          color={theme.muted}
          layout={{ paddingLeft: 8, paddingRight: 8 }}
        >
          {m(msg("No chats in this project yet."))}
        </Text>
      )}
    </SettingsPage>
  );
  const bar = (
    <NavigationBar
      itemStyle="standard"
      title={{ text: name }}
      {...(actions.length === 0
        ? {}
        : { menu: { title: m(msg("Project actions")), items: actions } })}
    />
  );
  // The composer has to be the last view inside the one that keeps it above the keyboard.
  return canEdit && shown && !coordinator && !from ? (
    <KeyboardInset layout={{ flex: 1 }} style={{ background: theme.sheetSolid }}>
      {bar}
      <View layout={{ flex: 1 }}>{page}</View>
      <TopicProjectComposer target={{ environmentId, slug }} name={name} />
    </KeyboardInset>
  ) : (
    <View layout={{ flex: 1 }}>
      {bar}
      {page}
    </View>
  );
}

/** Lets the chat the page was opened from run the project's work, while it does not yet. */
function EnableCoordinator(props: {
  readonly thread: EnvironmentThreadShell;
  readonly project: TopicProject;
}) {
  const m = useMessages();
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
  const busy = !threadRuntimeCanArchive(thread.runtime);
  return (
    <GroupedSection>
      <GroupedRow
        icon="square.stack.3d.up"
        title={m(msg("Enable coordinator mode"))}
        subtitle={
          busy
            ? m(msg("Available when this chat finishes its turn."))
            : m(msg("This chat hands work to other threads and messages you only when it matters."))
        }
        subtitleLines={0}
        disabled={busy || enabling}
        {...(enabling ? { accessory: <ActivityIndicator /> } : {})}
        onPress={() => {
          setEnabling(true);
          void enableCoordinatorMode(refOf(thread), project.slug).finally(() => setEnabling(false));
        }}
      />
    </GroupedSection>
  );
}

function ProjectKnowledge(props: {
  readonly detail: TopicProjectDetail;
  readonly editable: boolean;
  readonly onOpen: (kind: "instructions" | "memory" | "files") => void;
}) {
  const m = useMessages();
  const { detail, onOpen } = props;
  const count = detail.docs.length + detail.reports.length;
  const { percent } = topicProjectCapacity(detail.kbStats);
  return (
    <GroupedSection>
      <GroupedRow
        icon="text.alignleft"
        title={m(msg("Instructions"))}
        subtitle={
          topicProjectPreview(detail.instructions) ??
          (props.editable ? m(msg("Add instructions")) : m(msg("No instructions yet")))
        }
        chevron
        onPress={() => onOpen("instructions")}
      />
      <GroupedRow
        icon="brain"
        title={m(msg({ context: "tab, what a project remembers" })`Memory`)}
        subtitle={topicProjectPreview(detail.memory) ?? m(msg("No memory yet"))}
        chevron
        onPress={() => onOpen("memory")}
      />
      <GroupedRow
        icon="doc.text"
        title={m(msg("Files"))}
        subtitle={
          count === 0
            ? m(msg("No files yet"))
            : m(
                msg`${plural(
                  { count },
                  { one: part`${{ count }} file`, other: part`${{ count }} files` },
                )}`,
              )
        }
        {...(count === 0 ? {} : { detail: m(msg`${{ percent }}% used`) })}
        chevron
        onPress={() => onOpen("files")}
      />
    </GroupedSection>
  );
}

function ChatRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly editable: boolean;
  readonly onOpen: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const [removing, setRemoving] = useState(false);
  const { thread } = props;
  return (
    <View layout={{ flexDirection: "row", alignItems: "center" }}>
      <Pressable
        onPress={props.onOpen}
        layout={{
          flex: 1,
          minHeight: rem(3.5),
          justifyContent: "center",
          gap: 2,
          paddingLeft: rem(1),
          paddingRight: rem(1),
          paddingTop: 8,
          paddingBottom: 8,
        }}
      >
        <Text
          fontSize={size("body")}
          color={theme.foreground}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          {thread.title}
        </Text>
        <RelativeTimeText
          timestamp={thread.latestUserMessageAt ?? thread.updatedAt}
          fontSize={size("footnote")}
          color={theme.muted}
        />
      </Pressable>
      {removing ? (
        <View layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator />
        </View>
      ) : props.editable ? (
        <EllipsisMenu
          accessibilityTitle={m(msg`Actions for ${{ title: thread.title }}`)}
          items={[
            {
              id: "remove",
              title: m(msg("Remove from project")),
              systemImage: "xmark",
              destructive: true,
            },
          ]}
          onSelect={() => {
            setRemoving(true);
            void moveThreadToTopicProject(thread, null).finally(() => setRemoving(false));
          }}
        />
      ) : null}
    </View>
  );
}
