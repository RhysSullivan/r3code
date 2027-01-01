import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  indexTopicProjectThreadsById,
  resolveProjectCoordinatorThread,
  type TopicProjectMembership,
} from "@t3tools/client-runtime/topic-projects";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { ShipWheelIcon } from "lucide-react";
import { useId, useState } from "react";

import { useSetThreadCaptain } from "../../hooks/useSetThreadCaptain";
import {
  topicProjectCommands,
  useCanEditTopicProjects,
  useTopicProjectAction,
  useTopicProjectDetail,
} from "../../lib/topicProjects";
import { useDescendantSubagentShells, useQuietThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import { TopicProjectChatRow } from "./TopicProjectChatRow";
import { TopicProjectHeader } from "./TopicProjectHeader";
import { TopicProjectKnowledgeRail } from "./TopicProjectKnowledgeRail";
import { otherTopicProjectChats, projectCaptainOffer } from "./topicProjects.logic";

/** The project of the open chat: what its chats know, and any chats besides the main one. */
export function TopicProjectPanel(props: {
  readonly membership: TopicProjectMembership;
  readonly thread: EnvironmentThreadShell;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const { thread, membership } = props;
  const { project, copy } = membership;
  const gt = useGT();
  const chatsHeadingId = useId();
  const detail = useTopicProjectDetail(copy.environmentId, project.slug);
  const canEdit = useCanEditTopicProjects(copy.environmentId);
  const threadsById = indexTopicProjectThreadsById(useQuietThreadShells());
  const main = resolveProjectCoordinatorThread(project, threadsById);
  // The captain's own list has these.
  const workers = useDescendantSubagentShells(
    main?.captain ? scopeThreadRef(main.environmentId, main.id) : null,
  );
  const chats = otherTopicProjectChats(
    project,
    threadsById,
    new Set([
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      ...(main === undefined
        ? []
        : workers.map(({ id }) => scopedThreadKey(scopeThreadRef(main.environmentId, id)))),
    ]),
  );
  const offer = projectCaptainOffer(project, thread, threadsById);
  const data = detail.data;
  return (
    <div data-topic-project-panel="" className="flex min-w-0 flex-col">
      <div className="flex min-w-0 flex-col gap-3 ps-4.5 pe-2 pt-2.5 pb-3">
        <TopicProjectHeader
          environmentId={copy.environmentId}
          slug={project.slug}
          name={data?.name ?? copy.project.name}
          summary={data?.summary ?? copy.project.summary}
          project={data}
          copyEnvironmentIds={project.copies.map(({ environmentId }) => environmentId)}
          size="panel"
        />
        {offer === null ? null : (
          <EnableCoordinatorMode thread={thread} slug={project.slug} offer={offer} />
        )}
      </div>
      {data === null ? (
        <p role="status" className="px-4.5 pb-3 text-xs text-muted-foreground">
          {detail.error ?? gt`Loading…`}
        </p>
      ) : (
        <TopicProjectKnowledgeRail
          environmentId={copy.environmentId}
          project={data}
          canEdit={canEdit}
        />
      )}
      {chats.length === 0 ? null : (
        <section
          aria-labelledby={chatsHeadingId}
          className="flex min-w-0 flex-col gap-1 border-t border-border/60 px-2.5 py-3"
        >
          <h3 id={chatsHeadingId} className="px-2 text-sm font-medium">
            <T>Other chats</T>
          </h3>
          <ul className="flex flex-col">
            {chats.map((chat) => {
              const ref = scopeThreadRef(chat.environmentId, chat.id);
              return (
                <TopicProjectChatRow
                  key={scopedThreadKey(ref)}
                  thread={chat}
                  onOpen={() => props.onOpenThread(ref)}
                />
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function EnableCoordinatorMode(props: {
  readonly thread: EnvironmentThreadShell;
  readonly slug: string;
  readonly offer: "main" | "only";
}) {
  const { thread, slug, offer } = props;
  const gt = useGT();
  const canEdit = useCanEditTopicProjects(thread.environmentId);
  const setThreadCaptain = useSetThreadCaptain();
  const updateProject = useTopicProjectAction(topicProjectCommands.update);
  const [saving, setSaving] = useState(false);
  // The role comes with a new session, so the server refuses it during a turn.
  const running = !threadRuntimeCanArchive(thread.runtime);
  const enable = async () => {
    setSaving(true);
    const isMain =
      offer === "main" ||
      (await updateProject(
        { environmentId: thread.environmentId, input: { slug, coordinatorThreadId: thread.id } },
        gt`Could not save the project`,
      )) !== null;
    if (isMain) {
      await setThreadCaptain(scopeThreadRef(thread.environmentId, thread.id), true, {
        captainForProject: true,
      });
    }
    setSaving(false);
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <Button
        size="xs"
        variant="outline"
        disabled={!canEdit || running || saving}
        onClick={() => void enable()}
      >
        <ShipWheelIcon />
        <T>Enable coordinator mode</T>
      </Button>
      <p className="pe-2 text-xs text-muted-foreground">
        {running
          ? gt`Available when the current turn ends.`
          : gt`This chat then runs other threads for you and reports back here.`}
      </p>
    </div>
  );
}
