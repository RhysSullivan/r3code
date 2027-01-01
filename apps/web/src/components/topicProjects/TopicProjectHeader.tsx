import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TopicProjectDetail } from "@t3tools/contracts/topicProject";
import { T, useGT } from "gt-react";
import { EllipsisIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { discardComposerDraftContent } from "../../lib/discardComposerDraft";
import {
  topicProjectCommands,
  useCanEditTopicProjects,
  useTopicProjectAction,
} from "../../lib/topicProjects";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { topicProjectDraftId } from "./TopicProjectComposer";
import { TopicProjectDetailsDialog } from "./TopicProjectDetailsDialog";

/** A project's name and description with the ways to change or delete it. */
export function TopicProjectHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
  /** Null until the details have loaded, which editing needs. */
  readonly project: TopicProjectDetail | null;
  /** Every machine that holds the project. Deleting removes it from all of them. */
  readonly copyEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly size: "page" | "panel";
  readonly onDeleted?: () => void;
}) {
  const { environmentId, slug, name, summary, project, copyEnvironmentIds, size } = props;
  const gt = useGT();
  const canEdit = useCanEditTopicProjects(environmentId);
  const [editing, setEditing] = useState(false);
  const removeProject = useTopicProjectAction(topicProjectCommands.remove);
  const remove = async () => {
    const confirmed = await readLocalApi()?.dialogs.confirm(
      [
        gt`Delete project "${{ project: name }}"?`,
        gt`Its chats stay. Its files move to a trash folder on the server.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const results = await Promise.all(
      copyEnvironmentIds.map((copyEnvironmentId) =>
        removeProject(
          { environmentId: copyEnvironmentId, input: { slug } },
          gt`Could not delete the project`,
        ),
      ),
    );
    if (results.some((result) => result === null)) return;
    for (const copyEnvironmentId of copyEnvironmentIds) {
      discardComposerDraftContent(topicProjectDraftId(copyEnvironmentId, slug));
    }
    props.onDeleted?.();
  };
  const Heading = size === "page" ? "h1" : "h3";
  return (
    <header className={cn("flex min-w-0 flex-col", size === "page" && "gap-2")}>
      <div className="flex min-w-0 items-center gap-1">
        <Heading
          className={
            size === "page"
              ? "me-1 min-w-0 text-2xl font-semibold tracking-tight wrap-anywhere"
              : "min-w-0 flex-1 text-sm font-semibold wrap-anywhere"
          }
          dir={textDirection(name)}
        >
          {name}
        </Heading>
        <SharedTooltipTrigger
          render={
            <Button
              size={size === "page" ? "icon-sm" : "icon-xs"}
              variant="ghost-muted"
              aria-label={gt`Edit details`}
              disabled={!canEdit || project === null}
              onClick={() => setEditing(true)}
            />
          }
          label={gt`Edit details`}
        >
          <PencilIcon />
        </SharedTooltipTrigger>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size={size === "page" ? "icon-sm" : "icon-xs"}
                variant="ghost-muted"
                aria-label={gt`Project actions`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem disabled={!canEdit || project === null} onClick={() => setEditing(true)}>
              <PencilIcon />
              <T>Edit details</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" disabled={!canEdit} onClick={() => void remove()}>
              <Trash2Icon />
              <T>Delete project</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      {summary ? (
        <p
          className={cn(
            "text-muted-foreground wrap-anywhere",
            size === "page" ? "text-sm" : "text-xs",
          )}
          dir={textDirection(summary)}
        >
          {summary}
        </p>
      ) : null}
      {editing && project !== null ? (
        <TopicProjectDetailsDialog
          environmentId={environmentId}
          project={project}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </header>
  );
}
