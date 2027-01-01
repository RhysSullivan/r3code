import {
  AutoScrollActivator,
  type AutoScrollOptions,
  DndContext,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainRowStatus,
  projectRowStatus,
  captainWork,
  type CaptainWorker,
} from "@t3tools/client-runtime/state/captain";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  type TopicProjectArrangement,
  topicProjectBranch,
  type TopicProjectDrop,
  topicProjectDropAt,
  topicProjectHomes,
  type TopicProjectRow,
  topicProjectRows,
} from "@t3tools/client-runtime/topic-project-tree";
import {
  indexTopicProjectThreadsById,
  resolveProjectCoordinatorThread,
  type TopicProject,
  topicProjectIcon,
} from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { useParams } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, SquarePenIcon } from "lucide-react";
import { type MouseEvent as ReactMouseEvent, useRef, useState } from "react";

import { useAnyUnsentDraft, useThreadHasUnsentDraft } from "../../composerDraftStore";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useArrangeTopicProjects, useCanEditTopicProjects } from "../../lib/topicProjects";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { environmentThreadShells } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { useUiStateStore } from "../../uiStateStore";
import { SIDEBAR_AUTO_SCROLL, SIDEBAR_DRAG_DISTANCE } from "../Sidebar.drag";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { SidebarPointerSensor } from "../Sidebar.pointer";
import { TopicProjectIcon } from "../topicProjects/TopicProjectIcon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarGroup } from "../ui/sidebar";
import { SidebarSectionAction, SidebarSectionTitle } from "./SidebarSectionTitle";
import {
  draftPenClassName,
  draftSurfaceClassName,
  resolveSidebarThreadStatus,
  resolveThreadStatusPresentation,
  TopStatusIcon,
  useCaptainLine,
} from "./SidebarThreadRow";

const Preferences = Schema.Struct({
  collapsed: Schema.optional(Schema.Boolean),
  /** Slugs of projects that hide those under them. */
  folded: Schema.optional(Schema.Array(Schema.String)),
});
const PREFERENCES_KEY = "t3code:sidebar:topic-projects";
const NO_PREFERENCES: typeof Preferences.Type = {};
const NO_CAPTAIN_WORKERS_ATOM = Atom.make<ReadonlyArray<CaptainWorker>>([]);

/**
 * Claude-style Projects in the sidebar: one row per project across all linked machines. The row
 * stands for the project's main chat, which no other list shows.
 */
export function TopicProjectsSidebarSection(props: {
  readonly arrangement: TopicProjectArrangement;
  /** The machine a new project is made on. Null while none has projects. */
  readonly mainHostId: EnvironmentId | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeThreadKey: string | null;
  /** Opens the new-project form for one machine. */
  readonly onNewProject: (environmentId: EnvironmentId) => void;
  /** Opens the start screen of a project that has no main chat yet. */
  readonly onOpenProject: (environmentId: EnvironmentId, slug: string) => void;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { arrangement, mainHostId } = props;
  const [preferences, setPreferences] = useLocalStorage(
    PREFERENCES_KEY,
    NO_PREFERENCES,
    Preferences,
  );
  const activeSlug = useParams({
    strict: false,
    select: (params) => ("slug" in params && typeof params.slug === "string" ? params.slug : null),
  });
  const canEdit = useCanEditTopicProjects(mainHostId);
  if (mainHostId === null) return null;

  const threadsById = indexTopicProjectThreadsById(props.threads);
  const expanded = preferences.collapsed !== true;
  const folded = preferences.folded ?? [];

  return (
    // Folded, it is as far from the next title as the others are from each other.
    <SidebarGroup className={expanded ? undefined : "-mb-(--sidebar-content-inset)"}>
      <section data-topic-projects="" aria-label={gt`Projects`} className="flex min-w-0 flex-col">
        <SidebarSectionTitle
          expanded={expanded}
          onToggle={() => setPreferences({ ...preferences, collapsed: expanded })}
          action={
            <SidebarSectionAction
              label={gt`New project`}
              disabled={!canEdit}
              onClick={() => props.onNewProject(mainHostId)}
            />
          }
        >
          <T>Projects</T>
        </SidebarSectionTitle>
        {!expanded || arrangement.projects.length === 0 ? null : (
          <ProjectList
            arrangement={arrangement}
            folded={new Set(folded)}
            onFold={(slug, fold) =>
              setPreferences({
                ...preferences,
                folded: fold
                  ? [...new Set([...folded, slug])]
                  : folded.filter((other) => other !== slug),
              })
            }
            threadsById={threadsById}
            activeSlug={activeSlug}
            activeThreadKey={props.activeThreadKey}
            onOpenProject={props.onOpenProject}
            onOpenThread={props.onOpenThread}
          />
        )}
      </section>
    </SidebarGroup>
  );
}

interface ProjectListProps {
  readonly arrangement: TopicProjectArrangement;
  readonly folded: ReadonlySet<string>;
  readonly onFold: (slug: string, folded: boolean) => void;
  readonly threadsById: ReturnType<typeof indexTopicProjectThreadsById<EnvironmentThreadShell>>;
  readonly activeSlug: string | null;
  readonly activeThreadKey: string | null;
  readonly onOpenProject: (environmentId: EnvironmentId, slug: string) => void;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}

// The dragged row stops at the ends of the list, so scrolling by the row stops there too. By the
// pointer it would run on through the threads below.
const AUTO_SCROLL: AutoScrollOptions = {
  ...SIDEBAR_AUTO_SCROLL,
  activator: AutoScrollActivator.DraggableRect,
};
const DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToParentElement];
/** How far a row under another is set in. */
const INDENT = 14;

const isUnder = (row: TopicProjectRow, key: string) => row.key.startsWith(`${key}/`);

/**
 * The projects in the user's order, those that show under another below it. A row dragged between
 * two goes there, and onto one shows under it. The menu does the same and more.
 */
function ProjectList(props: ProjectListProps) {
  const { arrangement, threadsById } = props;
  const arrange = useArrangeTopicProjects();
  const connected = useConnectedEnvironmentIds();
  const rows = topicProjectRows(arrangement, props.folded);
  const listRef = useRef<HTMLUListElement>(null);
  const pointerRef = useRef(0);
  const [drag, setDrag] = useState<{
    readonly key: string;
    readonly drop: TopicProjectDrop | null;
  } | null>(null);
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, {
      distance: SIDEBAR_DRAG_DISTANCE,
      onAttach: () => {},
      onFinish: () => {},
      commitReleasePosition: true,
      onMove: ({ y }) => {
        pointerRef.current = y;
        return false;
      },
    }),
  );
  const showMenu = useProjectMenu(arrangement, rows, arrange);
  const dropAt = (key: string) => {
    const list = listRef.current;
    const dragged = rows.find((row) => row.key === key);
    if (list === null || dragged === undefined) return null;
    return topicProjectDropAt({
      arrangement,
      rows,
      heights: [...list.querySelectorAll<HTMLElement>("[data-project-row]")].map(
        (row) => row.offsetHeight + ROW_GAP,
      ),
      dragged,
      y: pointerRef.current - list.getBoundingClientRect().top,
      canNest: arrange?.canNest === true,
    });
  };

  return (
    <DndContext
      sensors={sensors}
      autoScroll={AUTO_SCROLL}
      modifiers={DRAG_MODIFIERS}
      onDragStart={({ active }) => setDrag({ key: String(active.id), drop: null })}
      onDragMove={({ active }) => {
        const key = String(active.id);
        const drop = dropAt(key);
        setDrag((current) =>
          current?.key === key &&
          current.drop?.rowKey === drop?.rowKey &&
          current.drop?.where === drop?.where
            ? current
            : { key, drop },
        );
      }}
      onDragCancel={() => setDrag(null)}
      onDragEnd={({ active }) => {
        setDrag(null);
        const drop = dropAt(String(active.id));
        if (drop !== null) void arrange?.move(drop.move);
      }}
    >
      <ul ref={listRef} className="relative flex flex-col gap-px">
        {rows.map((row) => {
          const { project } = row;
          const thread = resolveProjectCoordinatorThread(project, threadsById);
          const threadRef = thread && scopeThreadRef(thread.environmentId, thread.id);
          return (
            <ProjectRow
              key={row.key}
              row={row}
              thread={thread}
              movable={arrange !== null && arrangement.projects.length > 1}
              isOffline={
                !connected.includes(thread?.environmentId ?? project.primary.environmentId)
              }
              current={
                props.activeSlug === project.slug ||
                (threadRef !== undefined && scopedThreadKey(threadRef) === props.activeThreadKey)
              }
              carried={drag !== null && isUnder(row, drag.key)}
              drop={drag?.drop?.rowKey === row.key ? drag.drop : null}
              inside={
                row.folded ? topicProjectBranch(arrangement, project.slug).slice(1) : NO_PROJECTS
              }
              activeThreadKey={props.activeThreadKey}
              threadsById={threadsById}
              onFold={(folded) => props.onFold(project.slug, folded)}
              onOpen={() =>
                threadRef
                  ? props.onOpenThread(threadRef)
                  : props.onOpenProject(project.primary.environmentId, project.slug)
              }
              onContextMenu={(event) => void showMenu(row, event)}
            />
          );
        })}
      </ul>
    </DndContext>
  );
}

/** Between rows, so that a drop has no gap to fall into. */
const ROW_GAP = 1;
const NO_PROJECTS: ReadonlyArray<TopicProject> = [];

/** Everything a drag does to a project, and what it cannot. */
function useProjectMenu(
  arrangement: TopicProjectArrangement,
  rows: ReadonlyArray<TopicProjectRow>,
  arrange: ReturnType<typeof useArrangeTopicProjects>,
) {
  const gt = useGT();
  return async (row: TopicProjectRow, event: ReactMouseEvent) => {
    const api = readLocalApi();
    if (arrange === null || !api) return;
    event.preventDefault();
    const { slug } = row.project;
    const parent = row.parent?.slug ?? null;
    const beside = rows.filter((other) => (other.parent?.slug ?? null) === parent);
    const group = beside.filter(
      (other, index) =>
        beside.findIndex(({ project }) => project.slug === other.project.slug) === index,
    );
    const at = group.findIndex(({ project }) => project.slug === slug);
    const homes = arrange.canNest ? topicProjectHomes(arrangement, slug) : [];
    const showsAll = arrangement.nesting.everything[slug]?.on === true;
    const step = (by: -1 | 1) => {
      const target = group[at + by];
      if (target === undefined) return;
      void arrange.move({
        slug,
        from: parent,
        to: parent,
        beside: { slug: target.project.slug, placement: by < 0 ? "before" : "after" },
      });
    };
    const actions: ReadonlyArray<{
      readonly item: ContextMenuItem;
      readonly run?: () => void;
    }> = [
      { item: { id: "up", label: gt`Move up`, disabled: at <= 0 }, run: () => step(-1) },
      {
        item: { id: "down", label: gt`Move down`, disabled: at === group.length - 1 },
        run: () => step(1),
      },
      ...homes
        .filter((home) => home.project.slug !== parent)
        .map(({ project }) => ({
          item: { id: `move:${project.slug}`, label: project.name },
          run: () => void arrange.move({ slug, from: parent, to: project.slug }),
        })),
      ...homes
        .filter(({ shown }) => !shown)
        .map(({ project }) => ({
          item: { id: `show:${project.slug}`, label: project.name },
          run: () => void arrange.move({ slug, from: null, to: project.slug, keep: true }),
        })),
      ...(row.parent === null || !arrange.canNest
        ? []
        : [
            {
              item: {
                id: "out",
                label: gt`Take out of ${{ project: row.parent.name }}`,
              },
              run: () => void arrange.takeOut(slug, row.parent!.slug),
            },
          ]),
      ...(arrange.canNest
        ? [
            {
              item: {
                id: "everything",
                label: gt`Show every project here`,
                checked: showsAll,
                separatorBefore: true,
              },
              run: () => void arrange.showEverything(slug, !showsAll),
            },
          ]
        : []),
    ];
    const within = (prefix: string) =>
      actions.flatMap(({ item }) => (item.id.startsWith(prefix) ? [item] : []));
    const submenu = (id: string, label: string): ContextMenuItem[] => {
      const children = within(`${id}:`);
      return children.length === 0 ? [] : [{ id, label, children }];
    };
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          ...within("up"),
          ...within("down"),
          ...submenu("move", gt`Move into`),
          ...submenu("show", gt`Also show in`),
          ...within("out"),
          ...within("everything"),
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Success") actions.find(({ item }) => item.id === clicked.value)?.run?.();
  };
}

function ProjectRow(props: {
  readonly row: TopicProjectRow;
  readonly thread: EnvironmentThreadShell | undefined;
  readonly movable: boolean;
  readonly isOffline: boolean;
  readonly current: boolean;
  /** Under the row that is dragged, which takes it along. */
  readonly carried: boolean;
  readonly drop: TopicProjectDrop | null;
  /** The projects a folded row hides. */
  readonly inside: ReadonlyArray<TopicProject>;
  readonly activeThreadKey: string | null;
  readonly threadsById: ProjectListProps["threadsById"];
  /** Slugs of projects with an entry that waits for the user. */
  readonly onFold: (folded: boolean) => void;
  readonly onOpen: () => void;
  readonly onContextMenu: (event: ReactMouseEvent) => void;
}) {
  const gt = useGT();
  const { row, thread, drop } = props;
  const { project, depth, childCount, folded } = row;
  const { listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: row.key,
    disabled: !props.movable,
  });
  const indent = depth * INDENT;
  // As on a thread's row, an open chat shows its draft itself.
  const hasUnsentDraft = useThreadHasUnsentDraft(
    thread === undefined || props.current ? null : scopeThreadRef(thread.environmentId, thread.id),
  );
  return (
    <li
      ref={setNodeRef}
      data-project-row={project.slug}
      className={cn(
        "relative min-w-0",
        // Opaque under the button's see-through hover color, so rows do not show through.
        isDragging && "pointer-events-none z-20 rounded-(--control-radius) bg-sidebar shadow-lg",
        props.carried && "opacity-40",
      )}
      style={{
        transform: isDragging
          ? // Beside the pointer, or it would hide the row it is about to go into.
            `${CSS.Translate.toString(transform) ?? ""} translate(1.25rem, 65%)`
          : undefined,
      }}
    >
      <button
        type="button"
        data-sidebar-row={`project:${project.slug}`}
        data-sidebar-row-folds=""
        {...listeners}
        aria-current={props.current ? "page" : undefined}
        aria-expanded={childCount > 0 ? !folded : undefined}
        aria-level={depth + 1}
        onClick={props.onOpen}
        onContextMenu={props.onContextMenu}
        onKeyDown={(event) => {
          openContextMenuFromKeyboard(event);
          if (childCount === 0 || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            props.onFold(event.key === "ArrowLeft");
          }
        }}
        style={indent === 0 ? undefined : { paddingInlineStart: indent + 8 }}
        className={cn(
          // As tall with a line as without, so the rows below stay put when one comes or goes.
          "flex min-h-10 w-full min-w-0 cursor-pointer items-center rounded-(--control-radius) px-2 py-0.5 text-left outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-sidebar-row-active",
          childCount > 0 && "pe-8",
          hasUnsentDraft && draftSurfaceClassName,
          isDragging &&
            "cursor-grabbing bg-linear-to-b from-sidebar-row-active to-sidebar-row-active",
          drop?.where === "inside" && "bg-primary/10 ring-1 ring-inset ring-primary/70",
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <TopicProjectIcon icon={topicProjectIcon(project)} className="text-icon-muted" />
            <span
              className="min-w-0 flex-1 truncate text-sm leading-5 font-medium text-sidebar-foreground/90"
              dir={textDirection(project.name)}
            >
              {project.name}
            </span>
            {hasUnsentDraft ? (
              <DraftMark label={gt`Unsent draft`} />
            ) : props.inside.length === 0 ? null : (
              <InsideDraft
                projects={props.inside}
                threadsById={props.threadsById}
                activeThreadKey={props.activeThreadKey}
              />
            )}
            {thread ? <MainChatStatus thread={thread} /> : null}
          </span>
          {props.isOffline ? (
            <span className="block truncate ps-6 text-xs leading-4 text-sidebar-foreground/75">
              <T context="a project whose machine is away">Offline</T>
            </span>
          ) : thread?.captain ? (
            <CaptainLine thread={thread} />
          ) : null}
        </span>
      </button>
      {childCount === 0 ? null : (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={
            folded
              ? gt`Show the projects in ${{ project: project.name }}`
              : gt`Hide the projects in ${{ project: project.name }}`
          }
          aria-expanded={!folded}
          className="absolute end-1 top-2"
          onClick={() => props.onFold(!folded)}
        >
          <ChevronDownIcon
            className={cn(
              "transition-transform motion-reduce:transition-none",
              folded && "-rotate-90 rtl:rotate-90",
            )}
          />
        </Button>
      )}
      {drop === null || drop.where === "inside" ? null : (
        <span
          aria-hidden
          data-project-drop-line=""
          className={cn(
            "pointer-events-none absolute end-1 z-30 h-0.5 rounded-full bg-primary",
            drop.where === "before" ? "-top-px" : "-bottom-px",
          )}
          style={{ insetInlineStart: drop.depth * INDENT + 8 }}
        />
      )}
    </li>
  );
}

/** The pencil of a thread's row. First of the marks, so that none of the others moves for it. */
function DraftMark({ label }: { readonly label: string }) {
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          data-project-draft=""
          className="inline-flex shrink-0 items-center"
        />
      }
      label={label}
    >
      <SquarePenIcon aria-hidden className={draftPenClassName} />
    </SharedTooltipTrigger>
  );
}

/** The scoped keys of the projects' main chats. */
const mainChatKeys = (
  projects: ReadonlyArray<TopicProject>,
  threadsById: ProjectListProps["threadsById"],
): ReadonlyArray<string> =>
  projects.flatMap((project) => {
    const thread = resolveProjectCoordinatorThread(project, threadsById);
    return thread === undefined
      ? []
      : [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))];
  });

/** The mark of a folded project that a chat in it holds a draft. */
function InsideDraft(props: {
  readonly projects: ReadonlyArray<TopicProject>;
  readonly threadsById: ProjectListProps["threadsById"];
  readonly activeThreadKey: string | null;
}) {
  const gt = useGT();
  const hasDraft = useAnyUnsentDraft(
    mainChatKeys(props.projects, props.threadsById).filter((key) => key !== props.activeThreadKey),
  );
  return hasDraft ? <DraftMark label={gt`Unsent draft in here`} /> : null;
}

/** What a thread row's status slot says of the chat's work, as an icon alone. Nothing while it rests. */
function MainChatStatus({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const workers = useAtomValue(
    thread.captain
      ? environmentThreadShells.captainWorkersAtom(threadRef)
      : NO_CAPTAIN_WORKERS_ATOM,
  );
  const own = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    null,
    gt,
  );
  const ownStatus = projectRowStatus(own.status);
  const { status } = thread.captain
    ? captainRowStatus(ownStatus, thread, captainWork(workers))
    : { status: ownStatus };
  const shown =
    status === own.status
      ? own.topStatus
      : resolveThreadStatusPresentation(gt, {
          status,
          goal: false,
          woke: false,
          unread: own.isUnread,
        });
  return shown === null ? null : (
    <SharedTooltipTrigger
      render={<span className={cn("inline-flex shrink-0", shown.className)} />}
      label={shown.label}
    >
      <TopStatusIcon icon={shown.icon} />
      <span className="sr-only">{shown.label}</span>
    </SharedTooltipTrigger>
  );
}

/** The captain's own words, or what its threads are doing. Nothing while the project rests. */
function CaptainLine({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const line = useCaptainLine(thread);
  return line === null ? null : (
    <span
      className="block truncate ps-6 text-xs leading-4 text-sidebar-foreground/75"
      dir={textDirection(line.text)}
    >
      {line.text}
    </span>
  );
}
