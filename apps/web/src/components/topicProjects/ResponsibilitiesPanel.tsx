import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  responsibilityHandlerName,
  responsibilityLine,
  type ResponsibilityPanelItem,
  responsibilityPanel,
  responsibilityPanelTitle,
  responsibilityRequest,
  responsibilitySectionText,
  responsibilityTarget,
} from "@t3tools/client-runtime/responsibilities";
import {
  type SideThreadOpenIntent,
  sideThreadOpenIntentOf,
} from "@t3tools/client-runtime/side-thread";
import type { TopicProject } from "@t3tools/client-runtime/topic-projects";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isClosedResponsibility } from "@t3tools/contracts/responsibility";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CircleDashedIcon, EllipsisIcon, SearchIcon } from "lucide-react";
import { type MouseEvent, useState } from "react";

import { useCaptainActivityStore } from "../../captainActivityStore";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { markOpenedListItem, useOpenedListItem } from "../../lib/projectList";
import { useResponsibilityScope } from "../../lib/topicProjects";
import { cn, isMacPlatform } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadFamilies } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { AgentElapsed } from "../chat/AgentElapsed";
import { CaptainThreadRow, useStopCaptain } from "../chat/CaptainThreadsPanel";
import { ListEnd } from "../chat/ListEnd";
import { THREAD_DETAILS_PANEL_ROW_CLASS } from "../chat/threadDetailsPanelStyles";
import { RelativeTime } from "../RelativeTime";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type LoadedResponsibilities, ResponsibilitySources } from "./ResponsibilitySources";
import { OfflineNote } from "./OfflineNote";
import { ResponsibilityStatusIcon } from "./ResponsibilityStatusIcon";
import { useOpenResponsibility } from "./useOpenResponsibility";
import { useResponsibilityActions } from "./useResponsibilityActions";

/** Rows drawn at first, and each time the end comes near. */
const PAGE = 40;

type EntryItem = Extract<ResponsibilityPanelItem, { readonly type: "entry" }>;

interface PanelProps {
  /** The chat whose panel this is. Threads open beside it. */
  readonly hostRef: ScopedThreadRef;
  /** The chat of the project whose list it is: another one while the user goes through that. */
  readonly listRef: ScopedThreadRef;
  /** The project of that list. The panel covers those under it too, and rows then name theirs. */
  readonly project: TopicProject;
  /** Readies the chat's composer, for an answer to this question if there is one. */
  readonly onAnswer: () => void;
  /** Scrolls the chat to its end. */
  readonly onShowEnd: () => void;
}

/**
 * The thread details of a project's main chat: what the project takes care of and what each thing
 * waits for. A click goes straight to where the user can act on it or look at it. Threads show on
 * their own only while nothing in the list accounts for them, or before the list has anything.
 */
export function ResponsibilitiesPanel(props: PanelProps) {
  return (
    <ResponsibilitySources
      hostRef={props.hostRef}
      scope={useResponsibilityScope(props.project, props.listRef)}
    >
      {(sources) => <ResponsibilityList {...props} sources={sources} />}
    </ResponsibilitySources>
  );
}

export function ResponsibilityList(
  props: PanelProps & { readonly sources: ReadonlyArray<LoadedResponsibilities> },
) {
  const { listRef, sources } = props;
  const opened = useOpenedListItem(listRef);
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [renaming, setRenaming] = useState<string | null>(null);
  const { items, inProgress } = responsibilityPanel({ sources, query: query ?? "" });
  const { change, actionsFor } = useResponsibilityActions(items, setRenaming);
  const { missing, open, openPlace, openThread } = useOpenResponsibility(props);
  const host = sources.find(
    ({ project }) => scopedThreadKey(project.chatRef) === scopedThreadKey(listRef),
  );
  const reads = sources.map(({ threads }) => threads.familyRead);
  const sourceOf = (item: Exclude<ResponsibilityPanelItem, { readonly type: "section" }>) =>
    sources.find(({ project }) => project.key === item.project.key);

  const showMenu = async (item: EntryItem, source: LoadedResponsibilities, event: MouseEvent) => {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    const { entry, handlers } = item.view;
    const request = responsibilityRequest(entry, source.project);
    const asked =
      request !== null && source.reach.canOpen(request.threadRef, "message") ? request : null;
    const places = [
      ...handlers.flatMap((handler) => {
        const { threadRef } = handler;
        if (threadRef === null) return [];
        const name = responsibilityHandlerName(handler, m);
        return [
          {
            id: `thread:${handler.key}`,
            label: gt`Open ${{ name }}`,
            run: () => openThread(threadRef, name, source, "primary"),
          },
        ];
      }),
      ...(asked === null
        ? []
        : [
            {
              id: "request",
              label: gt`Go to what you wrote`,
              run: () =>
                openPlace(asked, source, { intent: "primary", answers: false, title: entry.title }),
            },
          ]),
    ];
    const edits = source.canEdit ? actionsFor(item) : [];
    if (places.length + edits.length === 0) return;
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          ...places.map(({ id, label }) => ({ id, label })),
          ...edits.map(({ id, label, disabled }, index) => ({
            id,
            label,
            disabled: disabled === true,
            separatorBefore: index === 0 && places.length > 0,
          })),
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag !== "Success") return;
    [...places, ...edits].find(({ id }) => id === clicked.value)?.run();
  };

  return (
    <div data-testid="project-responsibilities" className="pb-1.5">
      <div className="flex min-h-10 items-center gap-0.5 ps-4.5 pe-2 pt-1.5">
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground tabular-nums">
          {responsibilityPanelTitle({ inProgress }, m)}
        </h3>
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt({ context: "verb, find something in this project" })`Search`}
              aria-pressed={query !== null}
              onClick={() => {
                setLimit(PAGE);
                setQuery(query === null ? "" : null);
              }}
            >
              <SearchIcon />
            </Button>
          }
          label={gt({ context: "verb, find something in this project" })`Search`}
        />
        {host === undefined ? null : (
          <PanelMenu
            threadRef={listRef}
            canStop={host.threads.canOperate && host.threads.busy}
            working={host.rows.filter(({ active }) => active).length}
          />
        )}
      </div>
      {query === null ? null : (
        <div className="px-3 pb-2">
          <Input
            autoFocus
            size="sm"
            type="search"
            value={query}
            placeholder={gt`Find anything in this project`}
            aria-label={gt`Find anything in this project`}
            onChange={(event) => {
              setLimit(PAGE);
              setQuery(event.target.value);
            }}
          />
        </div>
      )}
      <OfflineNote sources={sources} />
      {items.length > 0 ? null : (
        <p className="px-4.5 pt-0.5 pb-3 text-xs text-muted-foreground">
          {reads.includes("failed") ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                for (const { project } of sources) {
                  const { environmentId, threadId } = project.chatRef;
                  threadFamilies.refresh(appAtomRegistry, environmentId, threadId);
                }
              }}
            >
              <T>Could not load threads. Retry</T>
            </Button>
          ) : reads.includes("pending") ? (
            gt`Loading…`
          ) : query !== null && query.trim() !== "" ? (
            <T>Nothing matches.</T>
          ) : (
            <T>What you ask for in this chat shows up here.</T>
          )}
        </p>
      )}
      <ul className="px-2">
        {items.slice(0, limit).map((item) => {
          if (item.type === "section") {
            return (
              <li
                key={item.key}
                className="flex h-7 items-end px-2.5 pb-1 text-2xs font-medium text-muted-foreground not-first:mt-1.5 not-first:h-8"
              >
                {responsibilitySectionText(item.section, m)}
              </li>
            );
          }
          const source = sourceOf(item);
          if (source === undefined) return null;
          if (item.type === "thread") {
            return (
              <CaptainThreadRow
                key={item.key}
                row={item.row}
                group={item.group}
                captainRef={source.project.chatRef}
                threads={source.threads}
                project={source === host ? null : source.project.name}
              />
            );
          }
          if (renaming === item.key) {
            const { id, title } = item.view.entry;
            return (
              <li key={item.key} className="px-1 py-1">
                <RenameForm
                  title={title}
                  onDone={async (next) => {
                    if (next === null || (await change(item, { type: "rename", id, title: next })))
                      setRenaming(null);
                  }}
                />
              </li>
            );
          }
          return (
            <EntryRow
              key={item.key}
              item={item}
              source={source}
              missing={missing}
              project={source === host ? null : source.project.name}
              opened={item.key === opened}
              onOpen={(intent) => {
                markOpenedListItem(listRef, item.key);
                open(item, source, intent);
              }}
              onContextMenu={(event) => void showMenu(item, source, event)}
            />
          );
        })}
      </ul>
      {limit < items.length ? <ListEnd key={limit} onNear={() => setLimit(limit + PAGE)} /> : null}
    </div>
  );
}

/** What is rarely needed, out of the way of a stray click. */
function PanelMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly canStop: boolean;
  readonly working: number;
}) {
  const gt = useGT();
  const { threadRef, working } = props;
  const threadKey = scopedThreadKey(threadRef);
  const activityShown = useCaptainActivityStore((state) => state.shown.has(threadKey));
  const { stopping, stopAll } = useStopCaptain(threadRef);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger
          render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`More actions`} />}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            onClick={() => useCaptainActivityStore.getState().setShown(threadKey, !activityShown)}
          >
            {activityShown ? gt`Hide captain activity` : gt`Show captain activity`}
          </MenuItem>
          {props.canStop ? (
            <MenuItem variant="destructive" onClick={() => setConfirming(true)}>
              <T>Stop everything…</T>
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Stop everything in this project?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt`${plural(
                { count: working },
                {
                  "=0": "This stops the captain. Write to it to go on.",
                  one: part`This stops the captain and the ${{ count: working }} thread that is working. Write to the captain to go on.`,
                  other: part`This stops the captain and the ${{ count: working }} threads that are working. Write to the captain to go on.`,
                },
              )}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={stopping}
              onClick={() => void stopAll().then(() => setConfirming(false))}
            >
              <T>Stop everything</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function RenameForm(props: {
  readonly title: string;
  /** Null keeps the title. */
  readonly onDone: (title: string | null) => Promise<void>;
}) {
  const gt = useGT();
  const [title, setTitle] = useState(props.title);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const next = title.trim();
    if (saving) return;
    setSaving(true);
    await props.onDone(next === "" || next === props.title ? null : next);
    setSaving(false);
  };
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Input
        autoFocus
        size="sm"
        aria-label={gt`Title`}
        maxLength={200}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          // The panel would take it to close.
          event.preventDefault();
          event.stopPropagation();
          void props.onDone(null);
        }}
      />
      <Button size="sm" type="submit" disabled={saving || title.trim() === ""}>
        <T>Save</T>
      </Button>
    </form>
  );
}

function EntryRow(props: {
  readonly item: EntryItem;
  readonly source: LoadedResponsibilities;
  readonly missing: ReadonlySet<string>;
  /** The project's name, where the panel covers several. */
  readonly project: string | null;
  /** The one last opened from the list. */
  readonly opened: boolean;
  readonly onOpen: (intent: SideThreadOpenIntent) => void;
  readonly onContextMenu: (event: MouseEvent) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item, source, onOpen } = props;
  const { view } = item;
  const { entry, status } = view;
  const target = responsibilityTarget(view, { ...source.reach, missing: props.missing });
  const line = responsibilityLine(view, target, m);
  const closed = isClosedResponsibility(view);
  const time =
    line.until === null
      ? null
      : formatUpcomingTimestamp(line.until, "locale", undefined, undefined, m);
  const until =
    time === null ? null : gt({ context: "a task the user put off until then" })`Until ${{ time }}`;
  const threadRef = target.place.type === "thread" ? target.place.threadRef : null;
  const mac = isMacPlatform(navigator.platform);
  return (
    // Rows far off screen cost no layout, so hundreds scroll like a few.
    <li className="[contain-intrinsic-size:auto_2.75rem] [content-visibility:auto]">
      <button
        type="button"
        data-responsibility={entry.id}
        data-status={status}
        data-leads-to={target.place.type}
        onClick={(event) => onOpen(sideThreadOpenIntentOf(event, mac))}
        onAuxClick={(event) => {
          if (event.button === 1) onOpen("alternate");
        }}
        onContextMenu={props.onContextMenu}
        onKeyDown={openContextMenuFromKeyboard}
        className={cn(
          "flex cursor-pointer items-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          THREAD_DETAILS_PANEL_ROW_CLASS,
          "h-auto items-start py-1.5",
          props.opened && "bg-accent",
        )}
        aria-current={props.opened ? "true" : undefined}
      >
        {line.since === null ? (
          <ResponsibilityStatusIcon status={status} className="mt-0.5 size-4" />
        ) : (
          <CircleDashedIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-info-foreground" />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            dir={textDirection(entry.title)}
            className={cn(
              "wrap-anywhere whitespace-normal",
              closed
                ? "line-clamp-1 text-muted-foreground"
                : "line-clamp-2 font-medium text-foreground/90",
            )}
          >
            {entry.title}
          </span>
          <span className="flex min-w-0 items-baseline gap-1 text-xs font-normal text-muted-foreground tabular-nums">
            <span
              className={cn(
                "min-w-0",
                status === "not_picked_up"
                  ? "line-clamp-2 wrap-anywhere whitespace-normal"
                  : "truncate",
              )}
              dir={textDirection(props.project ?? line.text)}
            >
              {props.project === null ? null : (
                <span data-responsibility-project="">
                  <bdi>
                    {source.isConnected
                      ? props.project
                      : gt`${{ project: props.project }} (offline)`}
                  </bdi>
                  {" · "}
                </span>
              )}
              {until === null ? null : (
                <span data-responsibility-until="">
                  {until}
                  {line.text === "" ? null : " · "}
                </span>
              )}
              <bdi>{line.text}</bdi>
            </span>
            {line.at !== null ? (
              <span className="shrink-0">
                · <RelativeTime timestamp={line.at} />
              </span>
            ) : line.since !== null && threadRef !== null ? (
              <span className="flex shrink-0 gap-1">
                ·
                <AgentElapsed
                  compact
                  environmentId={threadRef.environmentId}
                  agent={{ status: "running", startedAt: line.since, completedAt: null }}
                />
              </span>
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}
