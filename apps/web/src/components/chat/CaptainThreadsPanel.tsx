import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CAPTAIN_THREAD_GROUPS,
  captainThreadModel,
  removableFromCaptain,
  groupCaptainThreads,
  sharedCaptainModel,
  type CaptainThreadGroup,
  type CaptainThreadModel,
} from "@t3tools/client-runtime/state/captain";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleDashedIcon,
  CircleIcon,
  CircleSlashIcon,
  EyeIcon,
  EyeOffIcon,
  SearchIcon,
  SquareIcon,
} from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";

import { useCaptainActivityStore } from "~/captainActivityStore";
import { useMoveToCaptain } from "~/hooks/useMoveToCaptain";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  useDescendantSubagentShells,
  useExcludedSubagentIds,
  useTakenOverThere,
  useHiddenThreadKeys,
  useQuietThreadProjection,
  useReopenedRemoteTasks,
} from "~/state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment, threadFamilies } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";

import { CircleAlertFilledIcon, CircleCheckFilledIcon } from "../Icons";
import { RelativeTime } from "../RelativeTime";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { AgentElapsed } from "./AgentElapsed";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ListEnd } from "./ListEnd";
import { THREAD_DETAILS_PANEL_ROW_CLASS } from "./threadDetailsPanelStyles";
import { toSubagentElapsedInput } from "./threadSubagentsPanel.logic";

/** Threads drawn at first, and each time the end comes near. */
const PAGE = 40;
/** Below this, scanning the list beats typing. */
const SEARCH_FROM = 8;

const GROUP_ICON: Record<
  CaptainThreadGroup,
  { icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>; className: string }
> = {
  failed: { icon: CircleAlertFilledIcon, className: "text-destructive" },
  working: { icon: CircleDashedIcon, className: "text-info-foreground" },
  waiting: { icon: CircleIcon, className: "text-muted-foreground" },
  done: { icon: CircleCheckFilledIcon, className: "text-success-foreground" },
  stopped: { icon: CircleSlashIcon, className: "text-muted-foreground" },
};

const rowTitle = (row: ThreadSubagentOverviewRow) =>
  formatSubagentDisplayTitle(
    row.childShell?.title ?? row.subagent?.title ?? promptTitle(row.subagent?.prompt ?? "") ?? "",
  );

/** What a row says of its thread's time; null when its group says it all. */
function rowState(
  group: CaptainThreadGroup,
  row: ThreadSubagentOverviewRow,
  environmentId: ScopedThreadRef["environmentId"],
): ReactNode {
  switch (group) {
    case "failed":
    case "working":
      return (
        <AgentElapsed
          compact
          environmentId={environmentId}
          agent={toSubagentElapsedInput({
            status: row.status,
            startedAt: row.startedAt,
            completedAt: null,
          })}
        />
      );
    case "waiting":
      return <T context="a thread waiting for its turn">Queued</T>;
    case "done":
    case "stopped": {
      const endedAt = row.completedAt ?? row.updatedAt;
      return endedAt === null ? null : <RelativeTime timestamp={DateTime.formatIso(endedAt)} />;
    }
  }
}

function ModelName({ model: { label, provider } }: { readonly model: CaptainThreadModel }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
      {provider === undefined ? null : (
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={provider.displayName ?? provider.driver}
          acpRegistryIconUrl={provider.iconUrl}
          showBadge={false}
          iconClassName="size-3 opacity-60"
        />
      )}
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * The pull request a thread works on. Opens beside the captain, so review needs no other thread.
 * A button cannot hold another, so it lies over the row, on the line below the title.
 */
function RowPullRequest({
  link,
  captainRef,
}: {
  link: ThreadPullRequestLink;
  captainRef: ScopedThreadRef;
}) {
  const m = useMessages();
  const openLink = useOpenPrLink(captainRef);
  const state = resolvePullRequestState(
    { state: link.snapshot?.state ?? "open", isDraft: link.snapshot?.isDraft ?? false },
    m,
  );
  return (
    <span className="absolute end-2.5 top-7 flex h-4 items-center gap-1 text-xs tabular-nums">
      <state.Icon aria-hidden className={cn("size-3.5 shrink-0", state.toneClassName)} />
      <InlineButton
        aria-label={`#${link.number} ${state.label}`}
        onClick={(event) => openLink(event, link.url, captainRef)}
      >
        #{link.number}
      </InlineButton>
    </span>
  );
}

/** A row's click opens its thread beside the chat. */
function CaptainThreadButton(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly title: string;
  readonly captainRef: ScopedThreadRef;
  readonly onOpen: (threadId: ThreadId, intent: SideThreadOpenIntent) => void;
  readonly onRemove: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const sideThreadTrigger = useSideThreadTrigger();
  const { row, onRemove } = props;
  const { childThreadId } = row;
  const remote = useLinkedThreadOpener(
    props.captainRef,
    childThreadId === null ? (row.rawSubagent ?? row.subagent)?.remoteChild : undefined,
    props.title,
  );
  const openThread =
    childThreadId !== null
      ? (intent: SideThreadOpenIntent) => props.onOpen(childThreadId, intent)
      : remote
        ? // A plain click keeps the captain's chat on screen here too.
          (intent: SideThreadOpenIntent) => remote.open(intent === "primary" ? "panel" : intent)
        : null;
  return (
    <button
      type="button"
      data-captain-thread={childThreadId ?? row.key}
      disabled={openThread === null}
      {...sideThreadTrigger((intent) => openThread?.(intent), {
        extra: onRemove && { label: gt`Remove from captain`, run: onRemove },
      })}
      className={cn(
        "flex cursor-pointer items-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default",
        THREAD_DETAILS_PANEL_ROW_CLASS,
        "h-auto items-start py-1.5",
      )}
    >
      {props.children}
    </button>
  );
}

/** A captain's threads with what its panels say and do about them. */
export function useCaptainThreads(
  threadRef: ScopedThreadRef,
  /** The chat its threads open beside, when that is not the captain's own. */
  panelRef: ScopedThreadRef = threadRef,
) {
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId, threadId } = threadRef;
  useOpenThreadFamily(threadRef, true);
  const familyRead = threadFamilyRead(
    useAtomValue(threadFamilies.familyAtom(environmentId, threadId)),
  );
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const shells = useDescendantSubagentShells(threadRef);
  const hiddenKeys = useHiddenThreadKeys();
  const reopenedRemoteTasks = useReopenedRemoteTasks(threadRef);
  const takenOverThere = useTakenOverThere(threadRef);
  const excludedChildIds = useExcludedSubagentIds(threadRef);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const moveToCaptain = useMoveToCaptain();

  const { rows } = deriveThreadSubagentsOverview({
    currentThreadId: threadId,
    projection,
    shells,
    reopenedRemoteTaskIds: reopenedRemoteTasks,
    takenOverThere,
    isThreadHidden: (id) => hiddenKeys.has(scopedThreadKey(scopeThreadRef(environmentId, id))),
    excludedChildIds,
    resolve: m,
  });
  const models = new Map(
    rows.map((row) => [
      row.key,
      captainThreadModel(row, (remote) => providersByEnvironment.get(remote ?? environmentId), m),
    ]),
  );
  const sharedModel = sharedCaptainModel([...models.values()]);
  const busy =
    rows.some((row) => row.active) ||
    projection?.runs.some((run) =>
      ["preparing", "starting", "running", "waiting"].includes(run.status),
    ) === true;

  const open = (childThreadId: ThreadId, intent: SideThreadOpenIntent) =>
    openSideThread({
      threadRef: scopeThreadRef(environmentId, childThreadId),
      panelRef,
      // A plain click keeps the captain's chat on screen, whatever subagents do elsewhere.
      intent: intent === "primary" ? "panel" : intent === "alternate" ? "main" : intent,
      navigate: (ref) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
    });

  /** Undefined for a row the captain cannot give back, such as a thread one of its threads runs. */
  const removal = (row: ThreadSubagentOverviewRow) => {
    const removable = canOperate ? removableFromCaptain(row, threadRef) : null;
    return removable === null ? undefined : () => moveToCaptain([removable], { from: threadId });
  };

  return {
    rows,
    models,
    sharedModel,
    familyRead,
    busy,
    canOperate,
    open,
    removal,
  };
}

/** Stops the captain and every thread it runs. */
export function useStopCaptain({ environmentId, threadId }: ScopedThreadRef) {
  const gt = useGT();
  const stopThread = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const [stopping, setStopping] = useState(false);
  return {
    stopping,
    stopAll: async () => {
      setStopping(true);
      const result = await stopThread({ environmentId, input: { threadId } });
      setStopping(false);
      if (result._tag === "Failure") {
        toastManager.add({ type: "error", title: gt`Could not stop the threads` });
      }
    },
  };
}

/** One thread of a captain: how it is doing, on what, and its pull request. */
export function CaptainThreadRow(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly group: CaptainThreadGroup;
  readonly captainRef: ScopedThreadRef;
  readonly threads: Pick<
    ReturnType<typeof useCaptainThreads>,
    "models" | "sharedModel" | "open" | "removal"
  >;
  /** The project it belongs to, where a list covers several. */
  readonly project?: string | null;
}) {
  const { row, group, captainRef, threads, project = null } = props;
  const { environmentId } = captainRef;
  const title = rowTitle(row);
  const { icon: Icon, className } = GROUP_ICON[group];
  const isOver = group === "done" || group === "stopped";
  const model = threads.sharedModel === null ? (threads.models.get(row.key) ?? null) : null;
  const state = rowState(group, row, environmentId);
  const link = resolveThreadCurrentPullRequestLink(row.childShell?.pullRequests ?? []);
  const detail = group === "failed" ? row.childShell?.lastError : undefined;
  return (
    <li className="relative">
      <CaptainThreadButton
        row={row}
        title={title}
        captainRef={captainRef}
        onOpen={threads.open}
        onRemove={threads.removal(row)}
      >
        <Icon aria-hidden className={cn("size-4 shrink-0", className)} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            dir={textDirection(title)}
            className={cn(
              "truncate",
              isOver ? "text-muted-foreground" : "font-medium text-foreground/90",
            )}
          >
            {title}
          </span>
          {model === null && state === null && link === null && project === null ? null : (
            <span
              className={cn(
                "flex h-4 min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums",
                link !== null && "pe-16",
              )}
            >
              {project === null ? null : (
                <span className="truncate" dir={textDirection(project)}>
                  {project}
                </span>
              )}
              {project === null || (model === null && state === null) ? null : (
                <span aria-hidden>·</span>
              )}
              {model === null ? null : <ModelName model={model} />}
              {model === null || state === null ? null : <span aria-hidden>·</span>}
              {state === null ? null : <span className="shrink-0">{state}</span>}
            </span>
          )}
          {detail ? (
            <span
              dir={textDirection(detail)}
              className="line-clamp-2 text-xs font-normal whitespace-normal text-muted-foreground"
            >
              {detail}
            </span>
          ) : null}
        </span>
      </CaptainThreadButton>
      {link === null ? null : <RowPullRequest link={link} captainRef={captainRef} />}
    </li>
  );
}

/**
 * A captain's thread details: the threads it runs, those at work first. The user talks
 * to the captain, so a row says how its thread is doing, and opens it beside the chat. A project's
 * main chat shows what the project takes care of instead.
 */
export function CaptainThreadsPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const threads = useCaptainThreads(threadRef);
  const { rows, sharedModel, familyRead, busy, canOperate } = threads;
  const { stopping, stopAll } = useStopCaptain(threadRef);
  const threadKey = scopedThreadKey(threadRef);
  const activityShown = useCaptainActivityStore((state) => state.shown.has(threadKey));
  const [query, setQuery] = useState<string | null>(null);
  const [toggled, setToggled] = useState<ReadonlySet<CaptainThreadGroup>>(() => new Set());
  const [limit, setLimit] = useState(PAGE);
  const folded = foldSearchQuery(query ?? "");
  const groups = groupCaptainThreads(
    folded === "" ? rows : rows.filter((row) => foldSearchQuery(rowTitle(row)).includes(folded)),
  );
  const anyLive = (["working", "waiting"] as const).some((group) => groups.get(group)!.length > 0);
  const toggle = (group: CaptainThreadGroup) =>
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });

  const drawn: {
    readonly group: CaptainThreadGroup;
    readonly count: number;
    readonly isOpen: boolean;
    readonly shown: ReadonlyArray<ThreadSubagentOverviewRow>;
  }[] = [];
  let left = limit;
  for (const group of CAPTAIN_THREAD_GROUPS) {
    const members = groups.get(group)!;
    if (members.length === 0 || left <= 0) continue;
    // Beside live work, what is over starts folded: the captain handles failures. A search opens all it finds.
    const startsOpen = !anyLive || !(group === "done" || group === "stopped" || group === "failed");
    const isOpen = folded !== "" || startsOpen !== toggled.has(group);
    const shown = isOpen ? members.slice(0, left) : [];
    left -= shown.length;
    drawn.push({ group, count: members.length, isOpen, shown });
  }
  const isCut = left <= 0;

  return (
    <div data-testid="captain-threads" className="pb-1.5">
      <div className="flex min-h-10 items-center gap-0.5 ps-4.5 pe-2 pt-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h3 className="shrink-0 text-sm font-semibold text-foreground tabular-nums">
            {gt`${plural(
              { count: rows.length },
              {
                one: part`${{ count: rows.length }} thread`,
                other: part`${{ count: rows.length }} threads`,
              },
            )}`}
          </h3>
          {sharedModel === null ? null : <ModelName model={sharedModel} />}
        </div>
        {rows.length >= SEARCH_FROM ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Find a thread`}
                aria-pressed={query !== null}
                onClick={() => setQuery(query === null ? "" : null)}
              >
                <SearchIcon />
              </Button>
            }
            label={gt`Find a thread`}
          />
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={activityShown ? gt`Hide captain activity` : gt`Show captain activity`}
              aria-pressed={activityShown}
              onClick={() => useCaptainActivityStore.getState().setShown(threadKey, !activityShown)}
            >
              {activityShown ? <EyeOffIcon /> : <EyeIcon />}
            </Button>
          }
          label={activityShown ? gt`Hide captain activity` : gt`Show captain activity`}
        />
        {canOperate && busy ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Stop all threads`}
                disabled={stopping}
                onClick={() => void stopAll()}
              >
                {stopping ? <Spinner size="xs" /> : <SquareIcon className="fill-current" />}
              </Button>
            }
            label={gt`Stop the captain and all its threads`}
          />
        ) : null}
      </div>
      {query === null ? null : (
        <div className="px-3 pb-2">
          <Input
            autoFocus
            size="sm"
            type="search"
            value={query}
            placeholder={gt`Find a thread`}
            aria-label={gt`Find a thread`}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      {rows.length === 0 ? (
        <p className="px-4.5 pt-0.5 pb-3 text-xs text-muted-foreground">
          {familyRead === "failed" ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => threadFamilies.refresh(appAtomRegistry, environmentId, threadId)}
            >
              <T>Could not load threads. Retry</T>
            </Button>
          ) : (
            <T>
              Threads the captain starts show up here. To hand it one of yours, drag the thread onto
              the captain in the sidebar.
            </T>
          )}
        </p>
      ) : null}
      {drawn.map(({ group, count, isOpen, shown }) => {
        return (
          <section key={group} className="px-2 pb-1">
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => toggle(group)}
              className="group/captain-group flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-left text-2xs font-medium text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {group === "failed" ? (
                <T context="group of failed threads">Failed</T>
              ) : group === "working" ? (
                <T context="group of running threads">Working</T>
              ) : group === "waiting" ? (
                <T context="group of threads waiting to run">Waiting</T>
              ) : group === "done" ? (
                <T context="group of finished threads">Done</T>
              ) : (
                <T context="group of stopped threads">Stopped</T>
              )}
              <span className="tabular-nums">{count}</span>
              <ChevronRightIcon
                aria-hidden
                className={cn(
                  "ms-auto size-3.5 transition-transform motion-reduce:transition-none",
                  isOpen
                    ? "rotate-90 opacity-0 group-hover/captain-group:opacity-100 group-focus-visible/captain-group:opacity-100"
                    : "rtl:rotate-180",
                )}
              />
            </button>
            {isOpen ? (
              <ul>
                {shown.map((row) => (
                  <CaptainThreadRow
                    key={row.key}
                    row={row}
                    group={group}
                    captainRef={threadRef}
                    threads={threads}
                  />
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
      {isCut ? <ListEnd key={limit} onNear={() => setLimit(limit + PAGE)} /> : null}
      {folded !== "" && CAPTAIN_THREAD_GROUPS.every((group) => groups.get(group)!.length === 0) ? (
        <p className="px-4.5 pb-3 text-xs text-muted-foreground">
          <T>No thread matches.</T>
        </p>
      ) : null}
    </div>
  );
}
