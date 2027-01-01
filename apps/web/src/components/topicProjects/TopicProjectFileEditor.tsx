import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  isTopicProjectConflict,
  topicProjectCommands,
  topicProjectErrorMessage,
  useTopicProjectAction,
} from "../../lib/topicProjects";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { markdownProseDirection } from "../../textDirection";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";

export type TopicProjectText = "instructions" | "memory";

export interface OpenTopicProjectText {
  readonly kind: TopicProjectText;
  readonly content: string;
  readonly sha256: string;
}

/** Reads the current text from the server, so an edit never starts from a cached copy. */
export function useReadTopicProjectText(environmentId: EnvironmentId, slug: string) {
  const gt = useGT();
  const readProject = useTopicProjectAction(topicProjectCommands.read);
  return async (kind: TopicProjectText): Promise<OpenTopicProjectText | null> => {
    const project = await readProject(
      { environmentId, input: { slug } },
      kind === "instructions"
        ? gt`Could not open the project instructions`
        : gt`Could not open the project memory`,
    );
    if (project === null) return null;
    return kind === "instructions"
      ? { kind, content: project.instructions, sha256: project.instructionsSha256 }
      : { kind, content: project.memory, sha256: project.memorySha256 };
  };
}

export function TopicProjectFileEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly slug: string;
  readonly file: OpenTopicProjectText;
  readonly canEdit: boolean;
  readonly onClose: () => void;
}) {
  const { environmentId, slug } = props;
  const gt = useGT();
  const m = useMessages();
  const [file, setFile] = useState(props.file);
  const [draft, setDraft] = useState(props.file.content);
  const [problem, setProblem] = useState<
    { readonly kind: "conflict" } | { readonly kind: "failed"; readonly message: string } | null
  >(null);
  const [busy, setBusy] = useState(false);
  const readText = useReadTopicProjectText(environmentId, slug);
  const writeInstructions = useOrchestrationCommand(topicProjectCommands.writeInstructions, {
    reportFailure: false,
  });
  const writeMemory = useOrchestrationCommand(topicProjectCommands.writeMemory, {
    reportFailure: false,
  });
  const isInstructions = file.kind === "instructions";
  const title = isInstructions ? gt`Project instructions` : gt`Project memory`;
  const dirty = draft !== file.content;

  const save = async (expectedSha256: string) => {
    setBusy(true);
    const write = isInstructions ? writeInstructions : writeMemory;
    const result = await write({ environmentId, input: { slug, content: draft, expectedSha256 } });
    setBusy(false);
    if (result._tag === "Success") {
      props.onClose();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    setProblem(
      isTopicProjectConflict(error)
        ? { kind: "conflict" }
        : { kind: "failed", message: topicProjectErrorMessage(error, m) },
    );
  };
  const loadLatest = async () => {
    setBusy(true);
    const latest = await readText(file.kind);
    setBusy(false);
    if (latest === null) return;
    setFile(latest);
    setDraft(latest.content);
    setProblem(null);
  };
  // Replaces the version on the server now, not whichever one arrives by the time this saves.
  const overwrite = async () => {
    setBusy(true);
    const latest = await readText(file.kind);
    setBusy(false);
    if (latest !== null) await save(latest.sha256);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {isInstructions
              ? gt`Every chat in this project follows these.`
              : gt`Every chat in this project remembers this.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {problem === null ? null : (
            <Alert variant={problem.kind === "conflict" ? "warning" : "error"}>
              <AlertTitle>
                {problem.kind === "conflict"
                  ? gt`This changed since you opened it.`
                  : isInstructions
                    ? gt`Could not save the project instructions`
                    : gt`Could not save the project memory`}
              </AlertTitle>
              <AlertDescription>
                {problem.kind === "failed" ? (
                  problem.message
                ) : (
                  <>
                    <span>
                      <T>
                        Load the latest version to start from it, which drops your edits, or replace
                        it with yours.
                      </T>
                    </span>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void loadLatest()}
                      >
                        <T>Load latest</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void overwrite()}
                      >
                        <T>Replace with mine</T>
                      </Button>
                    </div>
                  </>
                )}
              </AlertDescription>
            </Alert>
          )}
          <Textarea
            aria-label={title}
            rows={16}
            autoFocus
            dir={markdownProseDirection(draft)}
            value={draft}
            readOnly={busy || !props.canEdit}
            onChange={(event) => setDraft(event.target.value)}
          />
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={busy || !dirty || !props.canEdit || problem?.kind === "conflict"}
            onClick={() => void save(file.sha256)}
          >
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
