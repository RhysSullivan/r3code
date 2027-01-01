import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { topicProjectsAtom } from "../../state/topicProjects.ts";
import { moveThreadToTopicProject } from "./topicProjectActions.ts";

const MOVE = "topic-project:move:";
const REMOVE = "topic-project:remove";

/** What a thread's menu offers to file it under a project or take it out. Nothing without projects. */
export function threadProjectMenu(thread: Pick<EnvironmentThreadShell, "id">) {
  const projects = appAtomRegistry.get(topicProjectsAtom);
  if (projects.length === 0) return [];
  const assigned = projects.find((project) => project.assignedThreadIds.includes(thread.id));
  return [
    {
      id: "topic-project-menu",
      title: m(msg({ context: "submenu, files a thread under a topic project" })`Move to Project`),
      image: "folder",
      subactions: [
        ...projects.map((project) => ({
          id: `${MOVE}${project.slug}`,
          title: project.name,
          on: project === assigned,
        })),
        ...(assigned === undefined
          ? []
          : [
              {
                id: REMOVE,
                title: m(msg`Remove from ${{ project: assigned.name }}`),
                image: "minus",
              },
            ]),
      ],
    },
  ];
}

/** Runs a pick from `threadProjectMenu`. False when the pick is another menu's. */
export function selectThreadProjectMenu(thread: EnvironmentThreadShell, id: string): boolean {
  if (id !== REMOVE && !id.startsWith(MOVE)) return false;
  void moveThreadToTopicProject(thread, id === REMOVE ? null : id.slice(MOVE.length));
  return true;
}
