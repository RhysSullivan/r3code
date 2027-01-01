import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { WorkLogBlock } from "./WorkLog";
import { use, useState, type ReactNode } from "react";
import {
  AGENT_ROWS_BEFORE_SCROLL,
  AGENT_ROWS_PAGE,
  orderAgentRows,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { observeIntersection } from "../../lib/observeIntersection";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

type AgentRow = Extract<TimelineRow, { kind: "event" }>["projectedItem"];

function AgentRows(props: {
  readonly agents: ReadonlyArray<AgentRow>;
  readonly renderAgent: (agent: AgentRow) => ReactNode;
}) {
  const gt = useGT();
  const [mounted, setMounted] = useState(AGENT_ROWS_PAGE);
  const scrolls = props.agents.length > AGENT_ROWS_BEFORE_SCROLL;
  return (
    <div
      {...(scrolls && {
        role: "group",
        "aria-label": gt`Subagents`,
        // Lets the keyboard scroll it.
        tabIndex: 0,
        className:
          "max-h-60 overflow-y-auto rounded-md [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
      })}
    >
      {orderAgentRows(props.agents, ({ item }) => item)
        .slice(0, mounted)
        .map(props.renderAgent)}
      {mounted < props.agents.length ? (
        <div
          key={mounted}
          className="h-px"
          ref={(end) => {
            if (end === null) return undefined;
            return observeIntersection(
              end,
              (entry) => {
                if (entry.isIntersecting) setMounted(mounted + AGENT_ROWS_PAGE);
              },
              { root: end.parentElement, rootMargin: "240px 0px" },
            );
          }}
        />
      ) : null}
    </div>
  );
}

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { item } = row.projectedItem;
  // Without a thread behind the view, as on a guest page, its requests are answered elsewhere.
  const visibility = ctx.threadRef === null ? "inherited" : row.projectedItem.visibility;
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  if (item.type === "subagent") {
    const disclosure = row.agentDisclosure;
    const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
    return (
      <WorkLogBlock continues={row.continuesWorkLog}>
        <AgentRows
          agents={row.subagents ?? [row.projectedItem]}
          renderAgent={({ item: child }) => (
            <V2LifecycleRow
              key={child.id}
              environmentId={ctx.activeThreadEnvironmentId}
              item={child}
              runs={ctx.runs}
              onOpenThread={ctx.onOpenThread}
            />
          )}
        />
        {disclosure ? (
          <button
            type="button"
            aria-expanded={disclosure.expanded}
            data-scroll-anchor-ignore
            onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
            className="ms-7 flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            {disclosure.expanded ? gt`Show less` : gt`Show ${{ count: disclosure.count }} more`}
            <Chevron aria-hidden className="size-3.5 shrink-0" />
          </button>
        ) : null}
      </WorkLogBlock>
    );
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "feedback_request") {
    return (
      <FeedbackRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "handoff_request") {
    return (
      <HandoffRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const lifecycleRow = (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      stoppedBy={row.stoppedBy}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
      onRetryWorkspacePreparation={
        retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
      }
    />
  );
  return item.type === "run_interrupt_result" ? (
    <WorkLogBlock continues={row.continuesWorkLog}>{lifecycleRow}</WorkLogBlock>
  ) : (
    lifecycleRow
  );
}
