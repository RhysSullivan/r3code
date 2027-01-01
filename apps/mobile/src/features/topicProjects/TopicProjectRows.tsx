import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { topicProjectIcon } from "@t3tools/client-runtime/topic-projects";
import { threadHasUnseenCompletion } from "@t3tools/client-runtime/state/thread-list";
import {
  topicProjectBranch,
  type TopicProjectDrop,
  topicProjectHomes,
  type TopicProjectMove,
  type TopicProjectRow,
  topicProjectRows,
} from "@t3tools/client-runtime/topic-project-tree";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { staleThreadRowEnvironmentIdsAtom } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  anyUnsentComposerDraftAtom,
  ensureComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { ThreadRowStatus, threadRowStatusLabel } from "../threads/thread-list-items";
import { selectedThreadRowColors } from "../threads/thread-list-row-appearance";
import { useCaptainRowStatus } from "../threads/use-captain-row-status";
import { showProjectChatEnd } from "./showProjectChatEnd";
import { arrangeTopicProject } from "./topicProjectActions";
import { TopicProjectIcon } from "./TopicProjectIcon";
import { resolveProjectCoordinatorThread, type TopicProject } from "./topicProjects";
import {
  canNestTopicProjectsAtom,
  canReorderTopicProjectsAtom,
  topicProjectArrangementAtom,
} from "./topicProjectsApi";
import { type TopicProjectScroller, useTopicProjectDrag } from "./useTopicProjectDrag";
import { useThreadsById, useTopicProjectHosts } from "./useTopicProjects";

type Pane = "screen" | "sidebar";

interface SectionProps {
  readonly pane: Pane;
  readonly scroller: TopicProjectScroller;
  /** The list row of the open thread, or null beside none. */
  readonly selectedThreadKey: string | null;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}

/** One Claude-style project each, which can be opened, folded and dragged. */
export function TopicProjectRows(props: SectionProps) {
  const gt = useGT();
  const arrangement = useAtomValue(topicProjectArrangementAtom);
  const threadsById = useThreadsById();
  const canReorder = useAtomValue(canReorderTopicProjectsAtom);
  const canNest = useAtomValue(canNestTopicProjectsAtom);
  const hosts = useTopicProjectHosts();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const folded = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences) ? preferences.value.foldedTopicProjects : undefined,
  );
  const move = (next: TopicProjectMove) =>
    void arrangeTopicProject((arrange) => arrange.move(next));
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
      Dialog.choose(
        title,
        projects.map((target) => ({ text: target.name, onPress: () => run(target) })),
      );
    const up = step(row, -1);
    const down = step(row, 1);
    const elsewhere = homes.flatMap(({ project }) =>
      project.slug === parent?.slug ? [] : [project],
    );
    const unshown = homes.flatMap(({ project, shown }) => (shown ? [] : [project]));
    const showsAll = arrangement.nesting.everything[slug]?.on === true;
    return [
      ...(up ? [{ name: "move-up", label: gt`Move up`, run: up }] : []),
      ...(down ? [{ name: "move-down", label: gt`Move down`, run: down }] : []),
      ...(elsewhere.length === 0
        ? []
        : [
            {
              name: "move-into",
              label: gt`Move into…`,
              run: () =>
                pick(gt`Move into`, elsewhere, (target) =>
                  move({ slug, from: parent?.slug ?? null, to: target.slug }),
                ),
            },
          ]),
      ...(unshown.length === 0
        ? []
        : [
            {
              name: "show-in",
              label: gt`Also show in…`,
              run: () =>
                pick(gt`Also show in`, unshown, (target) =>
                  move({ slug, from: null, to: target.slug, keep: true }),
                ),
            },
          ]),
      ...(parent === null || !canNest
        ? []
        : [
            {
              name: "take-out",
              label: gt`Take out of ${{ project: parent.name }}`,
              run: () => void arrangeTopicProject((arrange) => arrange.takeOut(slug, parent.slug)),
            },
          ]),
      ...(canNest
        ? [
            {
              name: "everything",
              label: showsAll ? gt`Stop showing every project here` : gt`Show every project here`,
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
    scroller: props.scroller,
    onDrop: move,
    // What a drag does, and more, for a finger that holds still.
    onHold: (row) =>
      void Dialog.choose(
        row.project.name,
        actionsOf(row).map(({ label, run }) => ({ text: label, onPress: run })),
      ),
  });
  const { drag, rows } = dragging;
  const fold = (slug: string) =>
    void savePreferences({
      transform: ({ foldedTopicProjects = [] }) => ({
        foldedTopicProjects: foldedTopicProjects.includes(slug)
          ? foldedTopicProjects.filter((other) => other !== slug)
          : [...foldedTopicProjects, slug],
      }),
    });
  if (rows.length === 0) {
    return (
      <Text
        className={cn(
          "text-sm",
          props.pane === "sidebar"
            ? "px-3 text-drawer-foreground-muted"
            : "px-5 text-foreground-muted",
        )}
      >
        {gt`Group chats about one topic, with shared instructions and memory.`}
      </Text>
    );
  }
  return (
    <View>
      {rows.map((row) => {
        const { project } = row;
        const coordinator = resolveProjectCoordinatorThread(project, threadsById);
        const environmentId = coordinator?.environmentId ?? project.primary.environmentId;
        const shared = {
          pane: props.pane,
          row,
          actions: actionsOf(row),
          isOffline: !hosts.some((host) => host.connected && host.environmentId === environmentId),
          inside: row.folded ? topicProjectBranch(arrangement, project.slug).slice(1) : [],
        };
        return (
          <DraggableRow
            key={`${row.key}:${dragging.drops}`}
            pane={props.pane}
            depth={row.depth}
            lifted={drag?.dragged.key === row.key}
            carried={drag !== null && row.key.startsWith(`${drag.dragged.key}/`)}
            drop={drag?.drop?.rowKey === row.key ? drag.drop : null}
            translation={dragging.translation}
            onHeight={(height) => dragging.onHeight(row.key, height)}
            onStart={(fingerY, rowY) => {
              if (canReorder) dragging.onStart(row.key, fingerY, rowY);
            }}
            onMove={dragging.onMove}
            onEnd={dragging.onEnd}
            fold={
              row.childCount === 0 ? null : (
                <FoldButton
                  pane={props.pane}
                  project={project}
                  folded={row.folded}
                  onPress={() => fold(project.slug)}
                />
              )
            }
          >
            {coordinator ? (
              <CoordinatedProjectRow
                {...shared}
                coordinator={coordinator}
                insideChats={shared.inside.flatMap(
                  (other) => resolveProjectCoordinatorThread(other, threadsById) ?? [],
                )}
                selected={
                  scopedThreadKey(coordinator.environmentId, coordinator.id) ===
                  props.selectedThreadKey
                }
                selectedThreadKey={props.selectedThreadKey}
                onOpenThread={props.onOpenThread}
              />
            ) : (
              <NewProjectRow {...shared} />
            )}
          </DraggableRow>
        );
      })}
    </View>
  );
}

interface RowAction {
  readonly name: string;
  readonly label: string;
  readonly run: () => void;
}

/** The row before or after this one in the same project. */
function neighbor(rows: ReadonlyArray<TopicProjectRow>, row: TopicProjectRow, by: -1 | 1) {
  const siblings = rows.filter(
    (other) =>
      other.key.slice(0, other.key.lastIndexOf("/") + 1) ===
      row.key.slice(0, row.key.lastIndexOf("/") + 1),
  );
  return siblings[siblings.findIndex(({ key }) => key === row.key) + by];
}

/** What iOS waits before it lifts a row or opens a menu, so a slow scroll does not lift one. */
const LONG_PRESS_MS = 500;
/** How far a row under another is set in. */
const INDENT = 18;

/**
 * Holding a row picks it up, and letting go in place opens its menu. Any earlier movement scrolls
 * the list and a tap opens the project.
 */
function DraggableRow(props: {
  readonly pane: Pane;
  readonly depth: number;
  readonly lifted: boolean;
  /** Under the lifted one, which takes it along. */
  readonly carried: boolean;
  readonly drop: TopicProjectDrop | null;
  readonly translation: SharedValue<number>;
  readonly onHeight: (height: number) => void;
  readonly onStart: (fingerY: number, rowY: number) => void;
  readonly onMove: (translation: number, fingerY: number) => void;
  readonly onEnd: (cancelled: boolean) => void;
  /** Beside the row, so a tap on it neither opens nor lifts the project. */
  readonly fold: ReactNode;
  readonly children: ReactNode;
}) {
  const { drop, lifted, translation } = props;
  const onStart = useEffectEvent((fingerY: number, rowY: number) => props.onStart(fingerY, rowY));
  const onMove = useEffectEvent((moved: number, fingerY: number) => props.onMove(moved, fingerY));
  const onEnd = useEffectEvent((cancelled: boolean) => props.onEnd(cancelled));
  const [gesture] = useState(() =>
    Gesture.Pan()
      .activateAfterLongPress(LONG_PRESS_MS)
      .shouldCancelWhenOutside(false)
      .runOnJS(true)
      .onStart((event) => onStart(event.absoluteY, event.y))
      .onUpdate((event) => onMove(event.translationY, event.absoluteY))
      .onFinalize((_event, success) => onEnd(!success)),
  );
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: lifted ? translation.value : 0 },
      // Aside once it moves, or it would hide the row it is about to go into.
      { translateX: lifted && translation.value !== 0 ? 28 : 0 },
    ],
    opacity: lifted && translation.value !== 0 ? 0.75 : 1,
    zIndex: lifted ? 1 : 0,
  }));
  const inset = props.pane === "sidebar" ? "inset-x-0" : "inset-x-2";
  return (
    <Reanimated.View
      style={style}
      onLayout={(event) => props.onHeight(event.nativeEvent.layout.height)}
    >
      {lifted ? (
        <View className={cn("absolute inset-y-0 rounded-xl bg-thread-selected shadow-md", inset)} />
      ) : null}
      {drop?.where === "inside" ? (
        <View
          testID="topic-project-drop-inside"
          className={cn("absolute inset-y-0 rounded-xl border border-primary bg-primary/10", inset)}
        />
      ) : null}
      <View className={cn("flex-row items-start", props.carried && "opacity-40")}>
        <GestureDetector gesture={gesture}>
          <View
            collapsable={false}
            className="min-w-0 flex-1"
            style={{ paddingLeft: props.depth * INDENT }}
          >
            {props.children}
          </View>
        </GestureDetector>
        {props.fold}
      </View>
      {drop === null || drop.where === "inside" ? null : (
        <View
          testID="topic-project-drop-line"
          pointerEvents="none"
          className={cn(
            "absolute right-3 h-0.5 rounded-full bg-primary",
            drop.where === "before" ? "top-0" : "bottom-0",
          )}
          style={{ left: drop.depth * INDENT + 12 }}
        />
      )}
    </Reanimated.View>
  );
}

/** Shows or hides the projects under one. */
function FoldButton(props: {
  readonly pane: Pane;
  readonly project: TopicProject;
  readonly folded: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { folded, project } = props;
  return (
    <Pressable
      testID={`topic-project-fold:${project.slug}`}
      accessibilityRole="button"
      accessibilityLabel={
        folded
          ? gt`Show the projects in ${{ project: project.name }}`
          : gt`Hide the projects in ${{ project: project.name }}`
      }
      accessibilityState={{ expanded: !folded }}
      className={cn(
        "h-11 w-11 items-center justify-center active:opacity-60",
        props.pane === "sidebar" ? "mr-0" : "mr-2",
      )}
      onPress={props.onPress}
    >
      <SymbolView
        name="chevron.down"
        size={13}
        tintColorClassName={
          props.pane === "sidebar" ? "accent-drawer-foreground-muted" : "accent-icon-muted"
        }
        type="monochrome"
        style={{ transform: [{ rotate: folded ? "-90deg" : "0deg" }] }}
      />
    </Pressable>
  );
}

interface SharedRowProps {
  readonly pane: Pane;
  readonly row: TopicProjectRow;
  readonly actions: ReadonlyArray<RowAction>;
  readonly isOffline: boolean;
}

/** A project without a main chat opens its page, where the first message starts one. */
function NewProjectRow(props: SharedRowProps) {
  const navigation = useNavigation();
  const { project } = props.row;
  return (
    <ProjectRow
      pane={props.pane}
      project={project}
      actions={props.actions}
      onPress={() =>
        navigation.navigate("TopicProject", {
          environmentId: project.primary.environmentId,
          slug: project.slug,
        })
      }
    />
  );
}

/** A project with a main chat opens it, and says what the chat's own row would. */
function CoordinatedProjectRow(
  props: SharedRowProps & {
    readonly coordinator: EnvironmentThreadShell;
    /** The main chats of the projects a folded row hides. */
    readonly insideChats: ReadonlyArray<EnvironmentThreadShell>;
    readonly selected: boolean;
    readonly selectedThreadKey: string | null;
    readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
  },
) {
  const m = useMessages();
  const { coordinator, pane, selected } = props;
  const gt = useGT();
  const { line, status, timerStartedAt } = useCaptainRowStatus(coordinator, { isProject: true });
  // An open chat shows its draft itself.
  const hasDraft = useAnyUnsentDraft(selected ? [] : [chatKey(coordinator)]);
  const hidesDraft = useAnyUnsentDraft(
    props.insideChats.map(chatKey).filter((key) => key !== props.selectedThreadKey),
  );
  const syncing = useAtomValue(staleThreadRowEnvironmentIdsAtom, (ids) =>
    ids.has(coordinator.environmentId),
  );
  const label = threadRowStatusLabel(status, {
    goalActive: coordinator.goal?.status === "active",
    unread: status === "ready" && !syncing && threadHasUnseenCompletion(coordinator),
  });
  const muted = selected
    ? selectedThreadRowColors.mutedForegroundClassName
    : pane === "sidebar"
      ? "text-drawer-foreground-muted"
      : "text-foreground-muted";
  return (
    <ProjectRow
      pane={pane}
      project={props.row.project}
      selected={selected}
      actions={props.actions}
      hasDraft={hasDraft}
      statusText={[
        hasDraft ? gt`Unsent draft` : hidesDraft ? gt`Unsent draft in here` : null,
        label?.label == null ? null : m(label.label),
        props.isOffline ? gt({ context: "a project whose machine is away" })`Offline` : line?.text,
      ]
        .filter(Boolean)
        .join(", ")}
      status={
        <>
          {hasDraft || hidesDraft ? <DraftMark selected={selected} /> : null}
          {label ? (
            <ThreadRowStatus
              environmentId={coordinator.environmentId}
              selected={selected}
              value={{ kind: "run", label, timerStartedAt }}
            />
          ) : null}
        </>
      }
      subtitle={
        props.isOffline || line ? (
          <Text className={cn("text-xs", muted)} numberOfLines={1}>
            {props.isOffline
              ? gt({ context: "a project whose machine is away" })`Offline`
              : line?.text}
          </Text>
        ) : null
      }
      onPress={() => {
        showProjectChatEnd(scopedThreadKey(coordinator.environmentId, coordinator.id));
        props.onOpenThread(coordinator);
      }}
    />
  );
}

const chatKey = (chat: EnvironmentThreadShell) => scopedThreadKey(chat.environmentId, chat.id);

function useAnyUnsentDraft(chatKeys: ReadonlyArray<string>): boolean {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts loading persisted composer drafts from native storage on first use
  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);
  return useAtomValue(anyUnsentComposerDraftAtom(chatKeys.join("\n")));
}

/** The pencil of a draft's row. First of the marks, so that none of the others moves for it. */
const DraftMark = ({ selected }: { readonly selected: boolean }) => (
  <View testID="project-draft">
    <SymbolView
      name="square.and.pencil"
      size={13}
      tintColorClassName={
        selected ? selectedThreadRowColors.iconTintClassName : "accent-adaptive-amber-700-300"
      }
      type="monochrome"
      weight="semibold"
    />
  </View>
);

function ProjectRow(props: {
  readonly pane: Pane;
  readonly project: TopicProject;
  readonly selected?: boolean;
  readonly hasDraft?: boolean;
  readonly status?: ReactNode;
  readonly subtitle?: ReactNode;
  /** The status and subtitle, for screen readers. */
  readonly statusText?: string;
  readonly actions: ReadonlyArray<RowAction>;
  readonly onPress: () => void;
}) {
  const { project, actions } = props;
  const sidebar = props.pane === "sidebar";
  const selected = props.selected === true;
  return (
    <Pressable
      testID={`topic-project:${project.slug}`}
      accessibilityRole="button"
      accessibilityLabel={[project.name, props.statusText].filter(Boolean).join(", ")}
      accessibilityState={{ selected }}
      accessibilityActions={actions.map(({ name, label }) => ({ name, label }))}
      onAccessibilityAction={({ nativeEvent }) =>
        actions.find(({ name }) => name === nativeEvent.actionName)?.run()
      }
      className={cn(
        // As tall with a line as without, so the rows below stay put when one comes or goes.
        "min-h-11 flex-row items-center gap-3 py-0.5 active:opacity-60",
        sidebar ? "rounded-xl px-3" : "px-5",
        props.hasDraft === true && "bg-warning-foreground/5",
        selected && "bg-thread-selected",
      )}
      onPress={props.onPress}
    >
      <TopicProjectIcon
        icon={topicProjectIcon(project)}
        size={18}
        tintColorClassName={
          selected
            ? selectedThreadRowColors.mutedIconTintClassName
            : sidebar
              ? "accent-drawer-foreground-muted"
              : "accent-icon-muted"
        }
      />
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-2">
          <Text
            className={cn(
              "min-w-0 flex-1 text-base",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : sidebar
                  ? "text-drawer-foreground"
                  : "text-foreground",
            )}
            numberOfLines={1}
          >
            {project.name}
          </Text>
          {props.status}
        </View>
        {props.subtitle}
      </View>
    </Pressable>
  );
}
