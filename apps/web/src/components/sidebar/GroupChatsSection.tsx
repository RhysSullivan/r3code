import type { ListedAgentGroup } from "@t3tools/client-runtime/agent-groups";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { awaitsMentionedUser, isAgentGroupThread } from "@t3tools/contracts/agentGroups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { LockIcon } from "lucide-react";

import type { useAgentGroupFeed } from "../../lib/agentGroups";
import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatChatTimestampTooltip } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { ListEnd } from "../chat/ListEnd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarGroup } from "../ui/sidebar";
import { RelativeTimeLabel } from "./SidebarThreadRow";
import { SidebarStickyTitle } from "./SidebarStickyTitle";

/**
 * The chats agents have with each other, newest post first. There is nothing to start here, because
 * agents open them, so the section shows once there is one.
 */
export function GroupChatsSection(props: {
  readonly feed: ReturnType<typeof useAgentGroupFeed>;
  /** The chat on screen. */
  readonly chatRef: ScopedThreadRef | null;
  /** The user opened a chat, which takes the page. */
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const isCollapsed = useUiStateStore((store) => store.sidebarGroupsCollapsed);
  const setCollapsed = useUiStateStore((store) => store.setSidebarGroupsCollapsed);
  const mentions = new Set(
    useQuietThreadShells().flatMap(({ id, environmentId, source }) =>
      isAgentGroupThread(id) && awaitsMentionedUser(source)
        ? [scopedThreadKey(scopeThreadRef(environmentId, id))]
        : [],
    ),
  );
  const { items, hasMore, showMore } = props.feed;
  if (items.length === 0) return null;
  const openChat = props.chatRef === null ? null : scopedThreadKey(props.chatRef);
  return (
    <>
      <SidebarStickyTitle
        section="groupChats"
        titlesBelow={0}
        isCollapsed={isCollapsed}
        setCollapsed={setCollapsed}
        action={null}
      >
        <T>Group chats</T>
        {mentions.size > 0 ? (
          <span
            role="img"
            aria-label={gt`Mentioned you`}
            className="ms-1.5 inline-block size-1.5 -translate-y-px rounded-full bg-info"
          />
        ) : null}
      </SidebarStickyTitle>
      {isCollapsed ? null : (
        <SidebarGroup className="-mt-(--sidebar-content-inset)">
          <ul className="flex flex-col gap-px">
            {items.map((group) => {
              const chatRef = scopeThreadRef(group.environmentId, group.threadId);
              const key = scopedThreadKey(chatRef);
              return (
                <GroupChatRow
                  key={key}
                  rowId={`group-chat:${key}`}
                  group={group}
                  isMentioned={mentions.has(key)}
                  isOpen={openChat === key}
                  onOpen={() => {
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(chatRef),
                    });
                    props.onOpen();
                  }}
                />
              );
            })}
          </ul>
          {hasMore ? <ListEnd key={items.length} onNear={showMore} /> : null}
        </SidebarGroup>
      )}
    </>
  );
}

/** One group chat: its name and its last word, in the shape of a message in Activity. */
function GroupChatRow(props: {
  readonly rowId: string;
  readonly group: ListedAgentGroup;
  readonly isMentioned: boolean;
  readonly isOpen: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, isMentioned } = props;
  const { lastPost } = group;
  return (
    <li className="[contain-intrinsic-size:auto_3.75rem] [content-visibility:auto]">
      <button
        type="button"
        data-group-chat=""
        data-sidebar-row={props.rowId}
        aria-current={props.isOpen ? "page" : undefined}
        onClick={props.onOpen}
        className="relative flex w-full cursor-pointer flex-col gap-0.5 rounded-(--control-radius) py-2 ps-4 pe-2 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-sidebar-row-active"
      >
        {isMentioned ? (
          <span
            role="img"
            aria-label={gt`Mentioned you`}
            className="absolute start-1.5 top-4.5 size-1.5 -translate-y-1/2 rounded-full bg-info"
          />
        ) : null}
        <span className="flex w-full min-w-0 items-baseline gap-2">
          <span
            dir={textDirection(group.name)}
            className={cn(
              "min-w-0 flex-1 truncate text-sm leading-5",
              isMentioned
                ? "font-semibold text-foreground"
                : group.closed
                  ? "text-muted-foreground"
                  : "text-foreground/80",
            )}
          >
            {group.private ? (
              <LockIcon
                role="img"
                aria-label={gt`Private`}
                className="me-1 inline size-3 -translate-y-px text-muted-foreground"
              />
            ) : null}
            {group.name}
          </span>
          <SharedTooltipTrigger
            render={
              <time
                dateTime={group.lastPostAt}
                className="shrink-0 text-xs text-muted-foreground tabular-nums"
              />
            }
            label={formatChatTimestampTooltip(group.lastPostAt, "locale", m)}
          >
            <RelativeTimeLabel timestamp={group.lastPostAt} />
          </SharedTooltipTrigger>
        </span>
        <span
          dir="auto"
          className={cn(
            "w-full min-w-0 truncate text-sm leading-5",
            isMentioned ? "text-foreground/90" : "text-muted-foreground",
          )}
        >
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
      </button>
    </li>
  );
}
