import { useAtomValue } from "@effect/atom-react";
import type { TopicProjectTarget } from "@t3tools/client-runtime/topic-project-details";
import type { TopicProjectFailure } from "@t3tools/client-runtime/topic-project-responses";
import type { TopicProjectDetail } from "@t3tools/contracts/topicProject";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { appAtomRegistry } from "../../state/registry.ts";
import { runTopicProjectCommand, topicProjectCommands } from "../../state/topicProjects.ts";

interface DetailState {
  readonly detail: TopicProjectDetail | null;
  readonly failure: TopicProjectFailure | null;
}

const detailFamily = Atom.family((key: string) =>
  Atom.make<DetailState>({ detail: null, failure: null }).pipe(
    Atom.withLabel(`nitro:topic-project-detail:${key}`),
  ),
);

/** One machine's copy of a project, shared by its page and the pages over it. */
const detailAtom = ({ environmentId, slug }: TopicProjectTarget) =>
  detailFamily(`${environmentId}\n${slug}`);

export function setTopicProjectDetail(target: TopicProjectTarget, detail: TopicProjectDetail) {
  appAtomRegistry.set(detailAtom(target), { detail, failure: null });
}

/** Reads the project again. A failure is shown beside what was read before. */
export async function reloadTopicProjectDetail(target: TopicProjectTarget): Promise<void> {
  const result = await runTopicProjectCommand(topicProjectCommands.get, target.environmentId, {
    slug: target.slug,
  });
  if (result._tag === "Success") setTopicProjectDetail(target, result.value);
  else {
    appAtomRegistry.update(detailAtom(target), (current) => ({ ...current, failure: result }));
  }
}

/** The opened project, read from its machine as the page appears. */
export function useTopicProjectDetail(target: TopicProjectTarget): DetailState {
  const { environmentId, slug } = target;
  const state = useAtomValue(detailAtom(target));
  useEffect(() => {
    void reloadTopicProjectDetail({ environmentId, slug });
  }, [environmentId, slug]);
  return state;
}
