import {
  responsibilityNeighbors,
  type ResponsibilityPanelItem,
} from "@t3tools/client-runtime/responsibilities";
import {
  isClosedResponsibility,
  type ResponsibilityUserChange,
} from "@t3tools/contracts/responsibility";
import { useGT } from "gt-react";

import { topicProjectCommands, useTopicProjectAction } from "../../lib/topicProjects";

type EntryItem = Extract<ResponsibilityPanelItem, { readonly type: "entry" }>;

interface ResponsibilityAction {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly run: () => void;
}

/** What the user can do to an entry by hand, for its menu. */
export function useResponsibilityActions(
  items: ReadonlyArray<ResponsibilityPanelItem>,
  onRename: (key: string) => void,
) {
  const gt = useGT();
  const run = useTopicProjectAction(topicProjectCommands.changeResponsibility);
  const change = async ({ project }: EntryItem, next: ResponsibilityUserChange) =>
    (await run(
      { environmentId: project.chatRef.environmentId, input: { slug: project.slug, change: next } },
      gt`Could not change the list`,
    )) !== null;
  const actionsFor = (item: EntryItem): ReadonlyArray<ResponsibilityAction> => {
    const { entry } = item.view;
    const { id } = entry;
    const rename = {
      id: "rename",
      label: gt({ context: "verb, change a title" })`Rename`,
      run: () => onRename(item.key),
    };
    if (isClosedResponsibility(entry)) {
      return [
        {
          id: "reopen",
          label: gt({ context: "verb, make a finished item open again" })`Reopen`,
          run: () => void change(item, { type: "reopen", id }),
        },
        rename,
      ];
    }
    const { up, down } = responsibilityNeighbors(items, item.key);
    return [
      {
        id: "done",
        label: gt`Mark done`,
        run: () => void change(item, { type: "close", id, status: "done" }),
      },
      rename,
      {
        id: "up",
        label: gt`Move up`,
        disabled: up === null,
        run: () => {
          if (up !== null)
            void change(item, { type: "move", id, targetId: up, placement: "before" });
        },
      },
      {
        id: "down",
        label: gt`Move down`,
        disabled: down === null,
        run: () => {
          if (down !== null)
            void change(item, { type: "move", id, targetId: down, placement: "after" });
        },
      },
      {
        id: "dropped",
        label: gt({ context: "verb, give up on a request" })`Drop`,
        run: () => void change(item, { type: "close", id, status: "dropped" }),
      },
    ];
  };
  return { change, actionsFor };
}
