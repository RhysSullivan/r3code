import {
  changedTopicProjects,
  type TopicProjectChatMark,
} from "@t3tools/client-runtime/topic-projects";
import { useEffect, useRef } from "react";

import {
  refreshTopicProject,
  useTopicProjectChanges,
  useMergedTopicProjects,
  useTopicProjectArrangementSync,
} from "../../lib/topicProjects";
import { useQuietThreadShells } from "../../state/entities";

/**
 * Reads projects again when their captain may have changed them, such as given one its name, and
 * keeps every machine's copy of how the user arranged them current.
 */
export function TopicProjectRefresher() {
  useTopicProjectArrangementSync();
  const projects = useMergedTopicProjects();
  const threads = useQuietThreadShells();
  const marksRef = useRef<ReadonlyMap<string, TopicProjectChatMark>>(new Map());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- servers push thread changes but not project ones, so a finished turn is the signal to read projects again
  useEffect(() => {
    const { marks, changed } = changedTopicProjects(marksRef.current, projects, threads);
    marksRef.current = marks;
    for (const { environmentId, slug } of changed) refreshTopicProject(environmentId, slug);
  }, [projects, threads]);
  const changes = useTopicProjectChanges();
  const seenRef = useRef<ReadonlyMap<string, number>>(new Map());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a server only says that a project's list changed, and the list is read again over HTTP
  useEffect(() => {
    const seen = seenRef.current;
    seenRef.current = new Map(
      changes.map(({ environmentId, revision }) => [environmentId, revision]),
    );
    for (const { environmentId, slug, revision } of changes) {
      if (seen.get(environmentId) !== revision) refreshTopicProject(environmentId, slug);
    }
  }, [changes]);
  return null;
}
