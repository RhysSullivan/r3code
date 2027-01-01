import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveProjectMention } from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectContextRecord } from "@t3tools/contracts/composerContext";
import { Link } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { LayersIcon } from "lucide-react";

import { showProjectChatEnd } from "~/lib/showProjectChatEnd";
import { useMergedTopicProjects, useTopicProjects } from "~/lib/topicProjects";
import { environmentThreadShells } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { TopicProjectIconOf } from "./topicProjects/TopicProjectIcon";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const NO_THREAD_ATOM = Atom.make<EnvironmentThreadShell | null>(null);

/**
 * Inline chip for a mentioned Claude Project, in the composer and in sent messages. Shows its
 * current name and opens its main chat, or its page while it has none.
 */
export function ProjectContextChip(props: {
  record: Pick<ProjectContextRecord, "environmentId" | "slug" | "name" | "mainThreadId">;
  copyMarkdown?: string;
}) {
  const gt = useGT();
  const { slug } = props.record;
  const lists = useTopicProjects();
  const isReadable = (id: EnvironmentId) => lists.some((entry) => entry.environmentId === id);
  const { name, deleted, environmentId, mainThreadId } = resolveProjectMention(
    props.record,
    useMergedTopicProjects(),
    isReadable(props.record.environmentId),
  );
  const chatIsOpen = useAtomValue(
    mainThreadId
      ? environmentThreadShells.quietThreadShellAtom({ environmentId, threadId: mainThreadId })
      : NO_THREAD_ATOM,
    // Without the machine's project list, the chat is a better guess than a page that needs it.
    (shell) => (shell === null ? !isReadable(environmentId) : shell.archivedAt === null),
  );
  return (
    <SharedTooltipTrigger
      render={
        <ContextChip
          kind="project"
          {...(deleted ? { state: "invalid" as const } : {})}
          render={
            mainThreadId && chatIsOpen ? (
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: mainThreadId }}
                onClick={() => showProjectChatEnd({ environmentId, threadId: mainThreadId })}
                draggable={false}
              />
            ) : (
              <Link
                to="/topic-projects/$environmentId/$slug"
                params={{ environmentId, slug }}
                draggable={false}
              />
            )
          }
          aria-label={gt`Project, ${{ name }}`}
          data-markdown-copy={props.copyMarkdown}
          className="no-underline"
        >
          <TopicProjectIconOf slug={slug} fallback={LayersIcon} />
          <ContextChipLabel dir={textDirection(name)}>{name}</ContextChipLabel>
        </ContextChip>
      }
      label={deleted ? gt`This project no longer exists` : gt({ context: "noun" })`Project`}
    />
  );
}
