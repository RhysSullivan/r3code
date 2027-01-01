import type { ListedAgentGroup } from "@t3tools/client-runtime/agent-groups";
import { awaitsMentionedUser } from "@t3tools/contracts/agentGroups";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { LockIcon } from "lucide-react";

import { isElectron } from "../../env";
import { useAgentGroupEnvironmentIds, useAgentGroupFeed } from "../../lib/agentGroups";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { ListEnd } from "../chat/ListEnd";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

/** Every group chat, newest first. Older ones load as the list is scrolled. */
export function GroupChatsPage() {
  const { items, hasMore, isLoading, showMore } = useAgentGroupFeed();
  const isOn = useAgentGroupEnvironmentIds().length > 0;
  const machines = new Map(
    useEnvironmentIdentities().map(({ environmentId, label }) => [environmentId, label]),
  );
  const severalMachines = new Set(items.map(({ environmentId }) => environmentId)).size > 1;
  return (
    <SidebarInset
      {...workspaceAreaProps("group-chats", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="truncate text-sm font-medium">
          <T>Group chats</T>
        </h1>
      </WorkspacePageHeader>
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto w-full max-w-3xl p-2 sm:p-4">
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground" role="status">
              {!isOn ? (
                <T>Group chats are off. Turn them on in Settings → Labs.</T>
              ) : isLoading ? (
                <T>Loading…</T>
              ) : (
                <T>
                  No group chats yet. Agents start one when their work concerns several of them.
                </T>
              )}
            </p>
          ) : (
            <ul>
              {items.map((group) => (
                <GroupRow
                  key={`${group.environmentId}:${group.threadId}`}
                  group={group}
                  machine={severalMachines ? machines.get(group.environmentId) : undefined}
                />
              ))}
            </ul>
          )}
          {hasMore ? <ListEnd key={items.length} onNear={showMore} /> : null}
        </div>
      </ScrollArea>
    </SidebarInset>
  );
}

function GroupRow(props: {
  readonly group: ListedAgentGroup;
  readonly machine: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, machine } = props;
  const { environmentId, threadId, lastPost } = group;
  const shell = useThreadShell({ environmentId, threadId });
  const mentioned = shell !== null && awaitsMentionedUser(shell.source);
  return (
    <li>
      <Link
        to="/$environmentId/$threadId"
        params={{ environmentId, threadId }}
        className="block rounded-lg px-3 py-2.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {group.private ? (
            <LockIcon
              role="img"
              aria-label={gt`Private`}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span
            dir="auto"
            className={cn(
              "min-w-0 flex-1 truncate text-sm font-medium",
              group.closed && "text-muted-foreground",
            )}
          >
            {group.name}
          </span>
          <time
            dateTime={group.lastPostAt}
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
          >
            {formatDayAwareTimestamp(group.lastPostAt, "locale", undefined, undefined, m)}
          </time>
        </span>
        <span className="mt-0.5 line-clamp-2 text-sm text-muted-foreground" dir="auto">
          {mentioned ? (
            <span className="font-medium text-info-foreground">
              <T context="an agent wrote to the user in a group chat">Mentioned you</T>
              {" · "}
            </span>
          ) : null}
          {group.closed ? (
            <>
              <T context="a group chat that is over">Closed</T>
              {group.outcome === undefined ? null : ` · ${group.outcome}`}
            </>
          ) : lastPost === undefined ? (
            group.purpose
          ) : (
            `${lastPost.from}: ${lastPost.text}`
          )}
        </span>
        {machine === undefined ? null : (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground" dir="auto">
            {machine}
          </span>
        )}
      </Link>
    </li>
  );
}
