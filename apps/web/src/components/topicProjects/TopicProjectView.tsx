import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  indexTopicProjectThreadsById,
  resolveProjectCoordinatorThread,
} from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { type ReactNode, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { isElectron } from "../../env";
import { useStableCallback } from "../../hooks/useStableCallback";
import { showProjectChatEnd } from "../../lib/showProjectChatEnd";
import {
  isTopicProjectNotFound,
  topicProjectCommands,
  useCanEditTopicProjects,
  useMergedTopicProjects,
  useTopicProjectAction,
  useTopicProjectDetail,
} from "../../lib/topicProjects";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useQuietThreadShells } from "../../state/entities";
import { allReachableShellsLiveAtom } from "../../state/shell";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { WorkspaceFileDropOverlay } from "../chat/TimelineOverlays";
import { makeWorkspaceFileDropHandlers } from "../chat/workspaceFileDrop";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { TopicProjectChatRow } from "./TopicProjectChatRow";
import { TopicProjectComposer } from "./TopicProjectComposer";
import { TopicProjectHeader } from "./TopicProjectHeader";
import { TopicProjectKnowledgeRail } from "./TopicProjectKnowledgeRail";
import { otherTopicProjectChats } from "./topicProjects.logic";

interface ViewProps {
  readonly environmentId: EnvironmentId;
  readonly slug: string;
}

function OpenProjectChat({ chatRef }: { readonly chatRef: ScopedThreadRef }) {
  const show = useEffectEvent(() => showProjectChatEnd(chatRef));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page that opened is only a way to the chat
  useLayoutEffect(() => show(), []);
  return (
    <Navigate to="/$environmentId/$threadId" params={buildThreadRouteParams(chatRef)} replace />
  );
}

/** Where a project starts. Once it has a main chat, that chat is the project. */
export function TopicProjectView({ environmentId, slug }: ViewProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const detail = useTopicProjectDetail(environmentId, slug);
  const merged = useMergedTopicProjects().find((candidate) => candidate.slug === slug);
  const listed =
    merged?.copies.find((copy) => copy.environmentId === environmentId)?.project ??
    merged?.primary.project;
  const allThreads = useQuietThreadShells();
  const environmentThreads = allThreads.filter((thread) => thread.environmentId === environmentId);
  const canEdit = useCanEditTopicProjects(environmentId);
  const [startingChat, setStartingChat] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const attachFiles = useStableCallback((files: File[]) =>
    composerRef.current?.addDroppedFiles(files),
  );
  const attachFolders = useStableCallback((folders: File[]) =>
    composerRef.current?.addDroppedFolders(folders),
  );
  const fileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setDraggingFiles,
    addFiles: attachFiles,
    addFolders: attachFolders,
  });
  const threadsAreLive = useAtomValue(allReachableShellsLiveAtom);

  const project = detail.data;
  const heading = project ?? listed;
  if (heading === undefined || isTopicProjectNotFound(detail.failure)) {
    return (
      <ProjectPage title={null}>
        {detail.error === null ? (
          <p role="status" className="p-6 text-sm text-muted-foreground">{gt`Loading…`}</p>
        ) : (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>
                {isTopicProjectNotFound(detail.failure)
                  ? gt`This project no longer exists`
                  : gt`Could not load the project`}
              </EmptyTitle>
              {isTopicProjectNotFound(detail.failure) ? null : (
                <>
                  <EmptyDescription>{detail.error}</EmptyDescription>
                  <div className="mt-5">
                    <Button size="sm" variant="outline" onClick={detail.refresh}>
                      <T>Try again</T>
                    </Button>
                  </div>
                </>
              )}
            </EmptyHeader>
          </Empty>
        )}
      </ProjectPage>
    );
  }

  const threadsById = indexTopicProjectThreadsById(allThreads);
  const copies = merged?.copies ?? [
    {
      environmentId,
      project: { ...heading, suggestedThreadIds: [], effectiveThreadIds: heading.threadIds },
    },
  ];
  const assignedThreadIds = merged?.assignedThreadIds ?? heading.threadIds;
  const main = resolveProjectCoordinatorThread({ copies }, threadsById);
  // A chat being started is listed before its first message is out; the start itself opens it.
  if (main !== undefined && !startingChat) {
    return <OpenProjectChat chatRef={scopeThreadRef(main.environmentId, main.id)} />;
  }
  // Until its machine's threads are in, a main chat only looks missing, and a message would start
  // a second one.
  const awaitsMain =
    !threadsAreLive && copies.some(({ project: copy }) => copy.coordinatorThreadId !== null);
  if (awaitsMain && !startingChat) {
    return (
      <ProjectPage title={heading.name}>
        <p role="status" className="p-6 text-sm text-muted-foreground">{gt`Loading…`}</p>
      </ProjectPage>
    );
  }
  const chats = otherTopicProjectChats({ copies, assignedThreadIds }, threadsById);
  // A chat being started is assigned before its thread exists.
  const unlistedCount = startingChat ? 0 : Math.max(0, assignedThreadIds.length - chats.length);

  return (
    <ProjectPage title={heading.name}>
      <div className="relative flex min-h-0 flex-1 flex-col" {...fileDropHandlers}>
        {draggingFiles ? <WorkspaceFileDropOverlay /> : null}
        <div className="@container min-h-0 flex-1 scrollbar-gutter-both overflow-y-auto">
          <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 @3xl:grid-cols-[minmax(0,1fr)_21rem] @3xl:gap-8 @3xl:px-8 @3xl:py-8">
            <div className="flex min-w-0 flex-col gap-6">
              <TopicProjectHeader
                environmentId={environmentId}
                slug={slug}
                name={heading.name}
                summary={heading.summary}
                project={project}
                copyEnvironmentIds={copies.map((copy) => copy.environmentId)}
                size="page"
                onDeleted={() => void navigate({ to: "/", replace: true })}
              />
              <TopicProjectComposer
                environmentId={environmentId}
                slug={slug}
                composerRef={composerRef}
                repos={heading.repos}
                projectThreads={chats.filter((thread) => thread.environmentId === environmentId)}
                environmentThreads={environmentThreads}
                starting={startingChat}
                onStartingChange={setStartingChat}
              />
              {chats.length === 0 && unlistedCount === 0 ? null : (
                <ProjectChats
                  slug={slug}
                  chats={chats}
                  unlistedCount={unlistedCount}
                  canEdit={canEdit}
                />
              )}
            </div>
            {project === null ? (
              <p role="status" className="text-sm text-muted-foreground">
                {detail.error ?? gt`Loading…`}
              </p>
            ) : (
              <TopicProjectKnowledgeRail
                environmentId={environmentId}
                project={project}
                canEdit={canEdit}
              />
            )}
          </div>
        </div>
      </div>
    </ProjectPage>
  );
}

function ProjectPage(props: { readonly title: string | null; readonly children: ReactNode }) {
  const gt = useGT();
  return (
    <SidebarInset
      {...workspaceAreaProps("topic-project", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Project breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current={props.title === null}>
              <WorkspaceBreadcrumbText>
                <T>Projects</T>
              </WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
            {props.title === null ? null : (
              <>
                <WorkspaceBreadcrumbSeparator>
                  <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
                </WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbItem current className="min-w-0 flex-1">
                  <WorkspaceBreadcrumbText>{props.title}</WorkspaceBreadcrumbText>
                </WorkspaceBreadcrumbItem>
              </>
            )}
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        {props.children}
      </div>
    </SidebarInset>
  );
}

function ProjectChats(props: {
  readonly slug: string;
  readonly chats: ReadonlyArray<EnvironmentThreadShell>;
  readonly unlistedCount: number;
  readonly canEdit: boolean;
}) {
  const { slug, chats, unlistedCount, canEdit } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const setThread = useTopicProjectAction(topicProjectCommands.setThread);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <section aria-label={gt`Project chats`} className="flex min-w-0 flex-col gap-1">
        <h2 className="px-2 text-xs font-medium text-muted-foreground">
          <T>Chats</T>
        </h2>
        {chats.length === 0 ? null : (
          <ul className="flex flex-col">
            {chats.map((thread) => (
              <TopicProjectChatRow
                key={`${thread.environmentId}:${thread.id}`}
                thread={thread}
                onOpen={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
                  })
                }
                action={
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Remove ${{ title: thread.title }} from this project`}
                        disabled={!canEdit}
                        onClick={() =>
                          void setThread(
                            {
                              environmentId: thread.environmentId,
                              input: { slug, threadId: thread.id, action: "unassign" },
                            },
                            gt`Could not remove the chat from the project`,
                          )
                        }
                      />
                    }
                    label={gt`Remove from Project`}
                  >
                    <XIcon />
                  </SharedTooltipTrigger>
                }
              />
            ))}
          </ul>
        )}
        {unlistedCount > 0 ? (
          <p className="px-2 text-xs text-muted-foreground">
            {gt`${plural(
              { count: unlistedCount },
              {
                one: part`${{ count: unlistedCount }} more chat is archived, deleted or too old to list here.`,
                other: part`${{ count: unlistedCount }} more chats are archived, deleted or too old to list here.`,
              },
            )}`}
          </p>
        ) : null}
      </section>
    </div>
  );
}
