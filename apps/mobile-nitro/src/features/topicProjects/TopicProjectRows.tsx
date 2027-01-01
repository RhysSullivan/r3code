import { useAtomValue } from "@effect/atom-react";
import {
  type CaptainWorker,
  captainRowLine,
  captainRowStatus,
  captainWork,
  projectRowStatus,
} from "@t3tools/client-runtime/state/captain";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import {
  topicProjectBranch,
  type TopicProjectDrop,
  topicProjectHomes,
  type TopicProjectMove,
  type TopicProjectRow,
  topicProjectRows,
} from "@t3tools/client-runtime/topic-project-tree";
import {
  resolveProjectCoordinatorThread,
  type TopicProject,
  topicProjectIcon,
} from "@t3tools/client-runtime/topic-projects";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import {
  canNestTopicProjectsAtom,
  canReorderTopicProjectsAtom,
  topicProjectArrangementAtom,
} from "../../state/topicProjects.ts";
import { environmentThreadShells, staleThreadRowEnvironmentIdsAtom } from "../../state/threads.ts";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { HoldDrag, type HoldDragHandlers } from "../../ui/HoldDrag.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { AccessibilityTitle, Pressable } from "../../ui/Pressable.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { chooseOption } from "../../ui/uikit.ts";
import { DONE_STATUS, Duration, GOAL_STATUS, STATUS_BY_STATUS } from "../home/ThreadListRow.tsx";
import { showProjectChatEnd } from "./showProjectChatEnd.ts";
import { arrangeTopicProject } from "./topicProjectActions.ts";
import { TopicProjectIcon } from "./TopicProjectIcon.tsx";
import { useAnyUnsentDraft } from "./unsentDrafts.ts";
import { useTopicProjectDrag } from "./useTopicProjectDrag.ts";
import { useThreadsById, useTopicProjectHosts } from "./useTopicProjects.ts";

type Pane = "screen" | "sidebar";

export interface TopicProjectRowsProps {
  readonly pane: Pane;
  /** What bars cover of the end of the list around it. */
  readonly bottomInset: number;
  /** The list row of the open thread, or null beside none. */
  readonly selectedThreadKey: string | null;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}

interface RowAction {
  readonly id: string;
  readonly title: string;
  readonly run: () => void;
}

/** How far a row under another is set in. */
const INDENT = 18;
const ROW_HEIGHT = 44;

/** A native sheet with one line for each action. */
async function choose(title: string, actions: ReadonlyArray<Omit<RowAction, "id">>) {
  if (actions.length === 0) return;
  const index = await chooseOption(
    title,
    actions.map((action) => ({ title: action.title, selected: false })),
  );
  actions[index]?.run();
}

/** The row before or after this one in the same project. */
function neighbor(rows: ReadonlyArray<TopicProjectRow>, row: TopicProjectRow, by: -1 | 1) {
  const under = (key: string) => key.slice(0, key.lastIndexOf("/") + 1);
  const siblings = rows.filter((other) => under(other.key) === under(row.key));
  return siblings[siblings.findIndex(({ key }) => key === row.key) + by];
}

const move = (next: TopicProjectMove) => void arrangeTopicProject((arrange) => arrange.move(next));

function fold(slug: string) {
  const { foldedTopicProjects } = readPreferences();
  void savePreferences({
    foldedTopicProjects: foldedTopicProjects.includes(slug)
      ? foldedTopicProjects.filter((other) => other !== slug)
      : [...foldedTopicProjects, slug],
  });
}

/** One Claude-style project each, which can be opened, folded and dragged. */
export function TopicProjectRows(props: TopicProjectRowsProps) {
  const m = useMessages();
  const theme = useTheme();
  const textSize = useTextRoles();
  const arrangement = useAtomValue(topicProjectArrangementAtom);
  const threadsById = useThreadsById();
  const canReorder = useAtomValue(canReorderTopicProjectsAtom);
  const canNest = useAtomValue(canNestTopicProjectsAtom);
  const hosts = useTopicProjectHosts();
  const folded = useAtomValue(preferencesAtom, (preferences) => preferences.foldedTopicProjects);
  const step = (row: TopicProjectRow, by: -1 | 1) => {
    const target = neighbor(dragging.rows, row, by);
    if (target === undefined) return undefined;
    const parent = row.parent?.slug ?? null;
    return () =>
      move({
        slug: row.project.slug,
        from: parent,
        to: parent,
        beside: { slug: target.project.slug, placement: by < 0 ? "before" : "after" },
      });
  };
  const actionsOf = (row: TopicProjectRow): ReadonlyArray<RowAction> => {
    if (!canReorder) return [];
    const { slug } = row.project;
    const parent = row.parent;
    const homes = canNest ? topicProjectHomes(arrangement, slug) : [];
    const pick = (
      title: string,
      projects: ReadonlyArray<TopicProject>,
      run: (target: TopicProject) => void,
    ) =>
      void choose(
        title,
        projects.map((target) => ({ title: target.name, run: () => run(target) })),
      );
    const up = step(row, -1);
    const down = step(row, 1);
    const elsewhere = homes.flatMap(({ project }) =>
      project.slug === parent?.slug ? [] : [project],
    );
    const unshown = homes.flatMap(({ project, shown }) => (shown ? [] : [project]));
    const showsAll = arrangement.nesting.everything[slug]?.on === true;
    return [
      ...(up ? [{ id: "move-up", title: m(msg("Move up")), run: up }] : []),
      ...(down ? [{ id: "move-down", title: m(msg("Move down")), run: down }] : []),
      ...(elsewhere.length === 0
        ? []
        : [
            {
              id: "move-into",
              title: m(msg("Move into…")),
              run: () =>
                pick(m(msg("Move into")), elsewhere, (target) =>
                  move({ slug, from: parent?.slug ?? null, to: target.slug }),
                ),
            },
          ]),
      ...(unshown.length === 0
        ? []
        : [
            {
              id: "show-in",
              title: m(msg("Also show in…")),
              run: () =>
                pick(m(msg("Also show in")), unshown, (target) =>
                  move({ slug, from: null, to: target.slug, keep: true }),
                ),
            },
          ]),
      ...(parent === null || !canNest
        ? []
        : [
            {
              id: "take-out",
              title: m(msg`Take out of ${{ project: parent.name }}`),
              run: () => void arrangeTopicProject((arrange) => arrange.takeOut(slug, parent.slug)),
            },
          ]),
      ...(canNest
        ? [
            {
              id: "everything",
              title: showsAll
                ? m(msg("Stop showing every project here"))
                : m(msg("Show every project here")),
              run: () =>
                void arrangeTopicProject((arrange) => arrange.showEverything(slug, !showsAll)),
            },
          ]
        : []),
    ];
  };
  const dragging = useTopicProjectDrag({
    arrangement,
    rows: topicProjectRows(arrangement, new Set(folded)),
    canNest,
    onDrop: move,
    // What a drag does, and more, for a finger that holds still.
    onHold: (row) => void choose(row.project.name, actionsOf(row)),
  });
  const { drag, rows } = dragging;
  const sidebar = props.pane === "sidebar";
  if (rows.length === 0) {
    const inset = rem(sidebar ? 0.75 : 1.25);
    return (
      <Text
        fontSize={textSize("footnote")}
        color={sidebar ? theme.drawerForegroundMuted : theme.muted}
        numberOfLines={0}
        layout={{ paddingLeft: inset, paddingRight: inset }}
      >
        {m(msg("Group chats about one topic, with shared instructions and memory."))}
      </Text>
    );
  }
  const contentOf = (row: TopicProjectRow) => {
    const { project } = row;
    const coordinator = resolveProjectCoordinatorThread(project, threadsById);
    const environmentId = coordinator?.environmentId ?? project.primary.environmentId;
    const inside = row.folded ? topicProjectBranch(arrangement, project.slug).slice(1) : [];
    if (coordinator === undefined) return <NewProjectRow pane={props.pane} project={project} />;
    return (
      <CoordinatedProjectRow
        pane={props.pane}
        project={project}
        isOffline={!hosts.some((host) => host.connected && host.environmentId === environmentId)}
        coordinator={coordinator}
        insideChats={inside.flatMap(
          (other) => resolveProjectCoordinatorThread(other, threadsById) ?? [],
        )}
        selectedThreadKey={props.selectedThreadKey}
        onOpenThread={props.onOpenThread}
      />
    );
  };
  const foldOf = (row: TopicProjectRow) =>
    row.childCount === 0 ? null : (
      <FoldButton
        pane={props.pane}
        project={row.project}
        folded={row.folded}
        onPress={() => fold(row.project.slug)}
      />
    );
  return (
    <View>
      {rows.map((row) => (
        <View key={row.key} ref={dragging.rowRef(row.key)}>
          <DropTarget pane={props.pane} drop={drag?.drop?.rowKey === row.key ? drag.drop : null}>
            <Holdable
              canHold={canReorder}
              bottomInset={props.bottomInset}
              name={row.project.name}
              actions={canReorder ? actionsOf(row) : []}
              onStart={(y) => dragging.onStart(row.key, y)}
              onMove={dragging.onMove}
              onEnd={dragging.onEnd}
              isLifted={drag?.dragged.key === row.key}
              // Under the lifted one, which takes it along.
              isCarried={drag !== null && row.key.startsWith(`${drag.dragged.key}/`)}
              depth={row.depth}
              aside={foldOf(row)}
            >
              {contentOf(row)}
            </Holdable>
          </DropTarget>
        </View>
      ))}
      {drag === null ? null : (
        <View
          ref={dragging.liftedRef}
          isUserInteractionEnabled={false}
          layout={{ position: "absolute", top: drag.top, left: 0, right: 0 }}
        >
          <View
            layout={{ ...FILL, ...fillInset(props.pane) }}
            style={{
              background: theme.threadSelected,
              cornerRadius: 12,
              boxShadow: LIFTED_SHADOW,
            }}
          />
          <View layout={ROW_LINE}>
            <View layout={{ flex: 1, minWidth: 0, paddingLeft: drag.dragged.depth * INDENT }}>
              {contentOf(drag.dragged)}
            </View>
            {foldOf(drag.dragged)}
          </View>
        </View>
      )}
    </View>
  );
}

const FILL = { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 } as const;
const ROW_LINE = { flexDirection: "row", alignItems: "flex-start" } as const;
const LIFTED_SHADOW = [{ offsetX: 0, offsetY: 4, blurRadius: 6, color: "#0000001a" }];

function fillInset(pane: Pane) {
  const inset = pane === "sidebar" ? 0 : rem(0.5);
  return { left: inset, right: inset };
}

/** Shows on a row what letting go of the held one would do. */
function DropTarget(props: {
  readonly pane: Pane;
  readonly drop: TopicProjectDrop | null;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  const { drop } = props;
  return (
    <View>
      {drop?.where === "inside" ? (
        <View
          layout={{ ...FILL, ...fillInset(props.pane), borderWidth: 1 }}
          style={{
            borderColor: theme.primary,
            background: colorWithAlpha(theme.primary, 0.1),
            cornerRadius: 12,
          }}
        />
      ) : null}
      {props.children}
      {drop === null || drop.where === "inside" ? null : (
        <View
          isUserInteractionEnabled={false}
          layout={{
            position: "absolute",
            left: drop.depth * INDENT + 12,
            right: rem(0.75),
            height: 2,
            ...(drop.where === "before" ? { top: 0 } : { bottom: 0 }),
          }}
          style={{ background: theme.primary, cornerRadius: 1 }}
        />
      )}
    </View>
  );
}

/**
 * Holding a row picks it up, and letting go in place opens its menu. Any earlier movement scrolls
 * the list and a tap opens the project.
 */
function Holdable(
  props: Omit<HoldDragHandlers, "onAction"> & {
    readonly canHold: boolean;
    readonly bottomInset: number;
    readonly name: string;
    readonly actions: ReadonlyArray<RowAction>;
    readonly isLifted: boolean;
    readonly isCarried: boolean;
    readonly depth: number;
    /** Beside the row, so a tap on it neither opens nor lifts the project. */
    readonly aside: ReactNode;
    readonly children: ReactNode;
  },
) {
  const { actions } = props;
  const run = (id: string) => actions.find((action) => action.id === id)?.run();
  const entries: ReadonlyArray<MenuEntry> = actions.map(({ id, title }) => ({ id, title }));
  const layout = { flex: 1, minWidth: 0, paddingLeft: props.depth * INDENT } as const;
  return (
    // Its copy is what moves. The row itself stays, because it has the touch.
    <View layout={ROW_LINE} style={{ opacity: props.isLifted ? 0 : props.isCarried ? 0.4 : 1 }}>
      {Platform.OS === "ios" ? (
        <HoldDrag
          canHold={props.canHold}
          bottomInset={props.bottomInset}
          accessibilityMenu={entries}
          onStart={props.onStart}
          onMove={props.onMove}
          onEnd={props.onEnd}
          onAction={run}
          layout={layout}
        >
          {props.children}
        </HoldDrag>
      ) : (
        <ContextMenu items={entries} title={props.name} onSelect={run} layout={layout}>
          {props.children}
        </ContextMenu>
      )}
      {props.aside}
    </View>
  );
}

/** Shows or hides the projects under one. */
function FoldButton(props: {
  readonly pane: Pane;
  readonly project: TopicProject;
  readonly folded: boolean;
  readonly onPress: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { folded, project } = props;
  const sidebar = props.pane === "sidebar";
  return (
    <Pressable
      accessibilityTitle={
        folded
          ? m(msg`Show the projects in ${{ project: project.name }}`)
          : m(msg`Hide the projects in ${{ project: project.name }}`)
      }
      layout={{
        width: ROW_HEIGHT,
        height: ROW_HEIGHT,
        alignItems: "center",
        justifyContent: "center",
        marginRight: sidebar ? 0 : rem(0.5),
      }}
      onPress={props.onPress}
    >
      <View style={{ rotate: folded ? -90 : 0 }}>
        <Icon
          name="chevron.down"
          size={13}
          color={sidebar ? theme.drawerForegroundMuted : theme.iconMuted}
        />
      </View>
    </Pressable>
  );
}

/** A project without a main chat opens its page, where the first message starts one. */
function NewProjectRow(props: { readonly pane: Pane; readonly project: TopicProject }) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { project } = props;
  return (
    <ProjectRow
      pane={props.pane}
      project={project}
      onPress={() =>
        navigation.navigate("TopicProject", {
          environmentId: project.primary.environmentId,
          slug: project.slug,
        })
      }
    />
  );
}

const NO_CAPTAIN_WORKERS_ATOM = Atom.make<ReadonlyArray<CaptainWorker>>([]);
const NOT_RUNNING_ATOM = Atom.make(false);

/** What a project's row says of the work of its main chat, which covers the threads it runs. */
function useProjectRowStatus(thread: EnvironmentThreadShell) {
  const m = useMessages();
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const workers = useAtomValue(
    thread.captain ? environmentThreadShells.captainWorkersAtom(ref) : NO_CAPTAIN_WORKERS_ATOM,
  );
  const running = useAtomValue(
    thread.captain ? environmentThreadShells.captainIsRunningAtom(ref) : NOT_RUNNING_ATOM,
  );
  const ownStatus = projectRowStatus(resolveThreadListRowStatus(thread));
  const { status, workingSince } = thread.captain
    ? captainRowStatus(ownStatus, thread, captainWork(workers))
    : { status: ownStatus, workingSince: null };
  return {
    status,
    timerStartedAt:
      workingSince ??
      (status === "preparing" || status === "working"
        ? resolveThreadWorkingStartedAt(thread)
        : status === "waiting"
          ? (thread.latestRun?.completedAt ?? null)
          : null),
    line: captainRowLine(thread, { running, unread: threadHasUnseenCompletion(thread) }, m),
  };
}

const chatKey = (chat: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(chat.environmentId, chat.id));

/** A project with a main chat opens it, and says what the chat's own row would. */
function CoordinatedProjectRow(props: {
  readonly pane: Pane;
  readonly project: TopicProject;
  readonly isOffline: boolean;
  readonly coordinator: EnvironmentThreadShell;
  /** The main chats of the projects a folded row hides. */
  readonly insideChats: ReadonlyArray<EnvironmentThreadShell>;
  readonly selectedThreadKey: string | null;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const textSize = useTextRoles();
  const { coordinator, pane } = props;
  const selected = chatKey(coordinator) === props.selectedThreadKey;
  const { line, status, timerStartedAt } = useProjectRowStatus(coordinator);
  // An open chat shows its draft itself.
  const hasDraft = useAnyUnsentDraft(selected ? [] : [chatKey(coordinator)]);
  const hidesDraft = useAnyUnsentDraft(
    props.insideChats.map(chatKey).filter((key) => key !== props.selectedThreadKey),
  );
  const syncing = useAtomValue(staleThreadRowEnvironmentIdsAtom, (ids) =>
    ids.has(coordinator.environmentId),
  );
  const entry =
    status === "working" && coordinator.goal?.status === "active"
      ? GOAL_STATUS
      : (STATUS_BY_STATUS[status] ??
        // A completion read from rows that are still checking in can be old news.
        (status === "ready" && !syncing && threadHasUnseenCompletion(coordinator)
          ? DONE_STATUS
          : undefined));
  const statusColor = selected ? theme.threadSelectedForeground : entry?.color(theme);
  const subtitle = props.isOffline
    ? m(msg({ context: "a project whose machine is away" })`Offline`)
    : (line?.text ?? null);
  return (
    <ProjectRow
      pane={pane}
      project={props.project}
      selected={selected}
      hasDraft={hasDraft}
      statusText={[
        hasDraft ? m(msg("Unsent draft")) : hidesDraft ? m(msg("Unsent draft in here")) : null,
        entry && m(entry.label),
        subtitle,
      ]
        .filter(Boolean)
        .join(", ")}
      status={
        <>
          {/* First of the marks, so that none of the others moves for it. */}
          {hasDraft || hidesDraft ? (
            <Icon
              name="square.and.pencil"
              size={13}
              color={selected ? theme.threadSelectedForeground : theme.draft}
            />
          ) : null}
          {entry && statusColor !== undefined ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Icon name={entry.icon} size={13} color={statusColor} />
              <Text fontSize={textSize("label")} fontWeight="bold" color={statusColor}>
                {m(entry.label)}
              </Text>
              {timerStartedAt === null ? null : (
                <Duration
                  environmentId={coordinator.environmentId}
                  startedAt={timerStartedAt}
                  color={statusColor}
                />
              )}
            </View>
          ) : null}
        </>
      }
      subtitle={subtitle}
      onPress={() => {
        showProjectChatEnd(chatKey(coordinator));
        props.onOpenThread({ environmentId: coordinator.environmentId, threadId: coordinator.id });
      }}
    />
  );
}

function ProjectRow(props: {
  readonly pane: Pane;
  readonly project: TopicProject;
  readonly selected?: boolean;
  readonly hasDraft?: boolean;
  readonly status?: ReactNode;
  readonly subtitle?: string | null;
  /** The status and subtitle, for screen readers. */
  readonly statusText?: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const textSize = useTextRoles();
  const { project, subtitle } = props;
  const sidebar = props.pane === "sidebar";
  const selected = props.selected === true;
  const muted = selected
    ? theme.threadSelectedForegroundMuted
    : sidebar
      ? theme.drawerForegroundMuted
      : theme.muted;
  const inset = rem(sidebar ? 0.75 : 1.25);
  return (
    <Pressable
      // As tall with a line as without, so the rows below stay put when one comes or goes.
      layout={{
        minHeight: ROW_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: rem(0.75),
        paddingLeft: inset,
        paddingRight: inset,
        paddingTop: rem(0.125),
        paddingBottom: rem(0.125),
      }}
      style={{
        cornerRadius: sidebar ? 12 : 0,
        ...(selected
          ? { background: theme.threadSelected }
          : props.hasDraft === true
            ? { background: colorWithAlpha(theme.warningForeground, 0.05) }
            : {}),
      }}
      onPress={props.onPress}
    >
      <TopicProjectIcon
        icon={topicProjectIcon(project)}
        size={18}
        color={selected || sidebar ? muted : theme.iconMuted}
      />
      <View layout={{ flex: 1, minWidth: 0 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: rem(0.5) }}>
          <Text
            fontSize={textSize("body")}
            color={
              selected
                ? theme.threadSelectedForeground
                : sidebar
                  ? theme.drawerForeground
                  : theme.foreground
            }
            numberOfLines={1}
            layout={{ flex: 1, minWidth: 0 }}
          >
            {project.name}
          </Text>
          {props.status}
        </View>
        {subtitle ? (
          <Text fontSize={textSize("label")} color={muted} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <AccessibilityTitle title={[project.name, props.statusText].filter(Boolean).join(", ")} />
    </Pressable>
  );
}
