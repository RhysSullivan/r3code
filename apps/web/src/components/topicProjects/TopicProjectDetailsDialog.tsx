import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TopicProjectDetail } from "@t3tools/contracts/topicProject";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { topicProjectCommands, useTopicProjectAction } from "../../lib/topicProjects";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";

export function TopicProjectDetailsDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly project: TopicProjectDetail;
  readonly onClose: () => void;
}) {
  const { environmentId, project } = props;
  const gt = useGT();
  const [name, setName] = useState(project.name);
  const [summary, setSummary] = useState(project.summary);
  const [saving, setSaving] = useState(false);
  const update = useTopicProjectAction(topicProjectCommands.update);
  const save = async () => {
    if (name.trim() === "" || saving) return;
    setSaving(true);
    const saved = await update(
      {
        environmentId,
        input: { slug: project.slug, name: name.trim(), summary: summary.trim() },
      },
      gt`Could not save the project`,
    );
    setSaving(false);
    if (saved) props.onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose();
      }}
    >
      <DialogPopup>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Edit project details</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5">
              <Label htmlFor="topic-project-edit-name">{gt`Name`}</Label>
              <Input
                id="topic-project-edit-name"
                autoFocus
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="topic-project-edit-summary">{gt`Description`}</Label>
              <Textarea
                id="topic-project-edit-summary"
                maxLength={2000}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={saving || name.trim() === ""}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
