import { stripLeadingMarkdownHeading } from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  TOPIC_PROJECT_MAX_DOC_BYTES,
  type TopicProjectDetail,
  type TopicProjectDoc,
} from "@t3tools/contracts/topicProject";
import { T, useGT } from "gt-react";
import {
  FileTextIcon,
  FileUpIcon,
  NotebookPenIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";

import {
  topicProjectCommands,
  type TopicProjectDocTarget,
  useTopicProjectAction,
} from "../../lib/topicProjects";
import { readLocalApi } from "../../localApi";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { TopicProjectCapacityBar } from "./TopicProjectCapacityBar";
import { TopicProjectDocViewer } from "./TopicProjectDocViewer";
import {
  type OpenTopicProjectText,
  TopicProjectFileEditor,
  type TopicProjectText,
  useReadTopicProjectText,
} from "./TopicProjectFileEditor";
import { looksBinary, markdownPreview, noteFileName } from "./topicProjects.logic";

interface RailProps {
  readonly environmentId: EnvironmentId;
  readonly project: TopicProjectDetail;
  readonly canEdit: boolean;
}

export function TopicProjectKnowledgeRail(props: RailProps) {
  const { environmentId, project, canEdit } = props;
  const [editing, setEditing] = useState<OpenTopicProjectText | null>(null);
  const [opening, setOpening] = useState(false);
  const readText = useReadTopicProjectText(environmentId, project.slug);
  const edit = async (kind: TopicProjectText) => {
    if (opening) return;
    setOpening(true);
    const text = await readText(kind);
    setOpening(false);
    if (text) setEditing(text);
  };
  return (
    <div className="flex min-w-0 flex-col gap-3 in-data-topic-project-panel:gap-0">
      <MemoryCard {...props} onEdit={() => void edit("memory")} />
      <InstructionsCard
        project={project}
        canEdit={canEdit}
        onEdit={() => void edit("instructions")}
      />
      <FilesCard {...props} />
      {editing === null ? null : (
        <TopicProjectFileEditor
          environmentId={environmentId}
          slug={project.slug}
          file={editing}
          canEdit={canEdit}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function RailCard(props: {
  readonly title: string;
  readonly action: ReactNode;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card/40 p-4 in-data-topic-project-panel:gap-2 in-data-topic-project-panel:rounded-none in-data-topic-project-panel:border-x-0 in-data-topic-project-panel:border-b-0 in-data-topic-project-panel:bg-transparent in-data-topic-project-panel:px-4.5 in-data-topic-project-panel:py-3"
    >
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h2 id={id} className="text-sm font-medium">
          {props.title}
        </h2>
        {props.action}
      </div>
      {props.children}
    </section>
  );
}

function IconAction(props: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={props.label}
          disabled={props.disabled}
          onClick={props.onClick}
        />
      }
      label={props.label}
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

function TextPreview(props: {
  readonly text: string;
  readonly empty: string;
  readonly label: string;
  readonly onOpen: () => void;
}) {
  // The rest is clamped away, so a long text is not laid out for six lines.
  const text = markdownPreview(stripLeadingMarkdownHeading(props.text.slice(0, 2_000)));
  return (
    <button
      type="button"
      aria-label={props.label}
      onClick={props.onOpen}
      className="cursor-pointer rounded-md text-left text-xs leading-relaxed text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="line-clamp-6 wrap-anywhere whitespace-pre-wrap">
        {text === "" ? props.empty : text}
      </span>
    </button>
  );
}

function InstructionsCard(props: {
  readonly project: TopicProjectDetail;
  readonly canEdit: boolean;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  return (
    <RailCard
      title={gt`Instructions`}
      action={
        <IconAction label={gt`Edit instructions`} disabled={!props.canEdit} onClick={props.onEdit}>
          <PencilIcon />
        </IconAction>
      }
    >
      <TextPreview
        text={props.project.instructions}
        empty={gt`Add instructions to tailor the responses in this project.`}
        label={gt`Open instructions`}
        onOpen={props.onEdit}
      />
    </RailCard>
  );
}

function MemoryCard(props: RailProps & { readonly onEdit: () => void }) {
  const { environmentId, project, canEdit } = props;
  const gt = useGT();
  const switchId = useId();
  const update = useTopicProjectAction(topicProjectCommands.update);
  const [pending, setPending] = useState<boolean | null>(null);
  const setAccountMemory = async (memoryGeneralEnabled: boolean) => {
    setPending(memoryGeneralEnabled);
    await update(
      { environmentId, input: { slug: project.slug, memoryGeneralEnabled } },
      gt`Could not change the project's memory`,
    );
    setPending(null);
  };
  return (
    <RailCard
      title={gt`Memory`}
      action={
        <IconAction label={gt`Edit memory`} disabled={!canEdit} onClick={props.onEdit}>
          <PencilIcon />
        </IconAction>
      }
    >
      <TextPreview
        text={project.memory}
        empty={gt`What chats in this project should remember will show here.`}
        label={gt`Open memory`}
        onOpen={props.onEdit}
      />
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={switchId}>{gt`Use account memory`}</Label>
        <Switch
          id={switchId}
          size="sm"
          checked={pending ?? project.memoryGeneralEnabled}
          disabled={!canEdit || pending !== null}
          onCheckedChange={(checked) => void setAccountMemory(checked)}
        />
      </div>
    </RailCard>
  );
}

function FilesCard({ environmentId, project, canEdit }: RailProps) {
  const gt = useGT();
  const { slug } = project;
  const files = [...project.docs, ...project.reports];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [viewing, setViewing] = useState<TopicProjectDocTarget | null>(null);
  const [addingNote, setAddingNote] = useState(false);
  const [uploading, setUploading] = useState(false);
  const writeDoc = useTopicProjectAction(topicProjectCommands.writeDoc);
  const removeDoc = useTopicProjectAction(topicProjectCommands.removeDoc);

  const confirm = async (question: string) =>
    (await readLocalApi()?.dialogs.confirm(question, { variant: "destructive" })) === true;
  const addDoc = async (fileName: string, content: string) => {
    if (
      project.docs.some((doc) => doc.fileName === fileName) &&
      !(await confirm(gt`Replace ${{ file: fileName }}?`))
    ) {
      return false;
    }
    const written = await writeDoc(
      { environmentId, input: { slug, fileName, content } },
      gt`Could not add ${{ file: fileName }}`,
    );
    return written !== null;
  };
  const upload = async (files: ReadonlyArray<File>) => {
    setUploading(true);
    for (const file of files) {
      const reject = (description: string) =>
        toastManager.add({
          type: "error",
          title: gt`Could not add ${{ file: file.name }}`,
          description,
        });
      if (file.size > TOPIC_PROJECT_MAX_DOC_BYTES) {
        reject(gt`A file can be at most 30 MB.`);
        continue;
      }
      const text = await file.text().catch(() => null);
      if (text === null || looksBinary(text)) {
        reject(gt`Only text, code and Markdown files can be added.`);
        continue;
      }
      await addDoc(file.name, text);
    }
    setUploading(false);
  };
  const remove = async (doc: TopicProjectDoc) => {
    if (!(await confirm(gt`Delete ${{ file: doc.fileName }} from this project?`))) return;
    await removeDoc(
      { environmentId, input: { slug, fileName: doc.fileName } },
      gt`Could not delete ${{ file: doc.fileName }}`,
    );
  };
  const view = (doc: Pick<TopicProjectDoc, "kind" | "fileName">) =>
    setViewing({ slug, kind: doc.kind, fileName: doc.fileName });

  return (
    <RailCard
      title={gt`Files`}
      action={
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={uploading ? gt`Adding files…` : gt`Add files`}
                disabled={!canEdit || uploading}
              />
            }
          >
            <PlusIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => fileInputRef.current?.click()}>
              <FileUpIcon />
              <T>Upload files</T>
            </MenuItem>
            <MenuItem onClick={() => setAddingNote(true)}>
              <NotebookPenIcon />
              <T>Add text content</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        aria-label={gt`Upload files`}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // Lets the same file be picked again.
          event.target.value = "";
          if (files.length > 0) void upload(files);
        }}
      />
      <TopicProjectCapacityBar stats={project.kbStats} />
      {files.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Add files that every chat in this project can use.</T>
        </p>
      ) : (
        <FileList
          files={files}
          onOpen={view}
          onDelete={canEdit ? (file) => void remove(file) : undefined}
        />
      )}
      {viewing === null ? null : (
        <TopicProjectDocViewer
          environmentId={environmentId}
          target={viewing}
          onClose={() => setViewing(null)}
        />
      )}
      {addingNote ? <NoteDialog onAdd={addDoc} onClose={() => setAddingNote(false)} /> : null}
    </RailCard>
  );
}

function FileList(props: {
  readonly files: ReadonlyArray<TopicProjectDoc>;
  readonly onOpen: (file: TopicProjectDoc) => void;
  readonly onDelete: ((file: TopicProjectDoc) => void) | undefined;
}) {
  const gt = useGT();
  return (
    <ul aria-label={gt`Files`} className="-mx-2 flex max-h-96 flex-col overflow-y-auto">
      {props.files.map((file) => (
        <li
          key={file.id}
          className="group/file flex min-w-0 items-center gap-1 rounded-md pe-1 hover:bg-accent/50"
        >
          <button
            type="button"
            onClick={() => props.onOpen(file)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
            <span className="min-w-0 flex-1 truncate">{file.fileName}</span>
          </button>
          {props.onDelete ? (
            <span className="opacity-0 group-hover/file:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <IconAction
                label={gt`Delete ${{ file: file.fileName }}`}
                onClick={() => props.onDelete?.(file)}
              >
                <Trash2Icon />
              </IconAction>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function NoteDialog(props: {
  readonly onAdd: (fileName: string, content: string) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const fileName = noteFileName(title);
  const canSave = fileName !== "" && content.trim() !== "" && !saving;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const added = await props.onAdd(fileName, content);
    setSaving(false);
    if (added) props.onClose();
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
              <T>Add text content</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5">
              <Label htmlFor="topic-project-note-title">{gt`Title`}</Label>
              <Input
                id="topic-project-note-title"
                autoFocus
                maxLength={120}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="topic-project-note-content">{gt`Text`}</Label>
              <Textarea
                id="topic-project-note-content"
                rows={8}
                value={content}
                onChange={(event) => setContent(event.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!canSave}>
              <T>Add content</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
