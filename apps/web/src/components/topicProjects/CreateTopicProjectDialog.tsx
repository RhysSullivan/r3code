import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { captainsFor } from "@t3tools/client-runtime/state/captain";
import {
  type NewTopicProjectSubmission,
  newTopicProjectSubmission,
} from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import { create } from "zustand";

import { useMoveToCaptain } from "../../hooks/useMoveToCaptain";
import {
  topicProjectCommands,
  useCanEditTopicProjects,
  useTopicProjectAction,
} from "../../lib/topicProjects";
import { randomUUID } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DialogWindow } from "../DialogWindow";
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
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { useCreateTopicProject } from "./useCreateTopicProject";

interface Target {
  /** The machine to make the project on. */
  readonly environmentId: EnvironmentId;
  /** A thread there to file in the new project. */
  readonly threadId?: ThreadId;
}
interface Request extends Target {
  readonly key: string;
}

const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

export function openCreateTopicProjectDialog({ environmentId, threadId }: Target) {
  useRequest.setState({
    request: { key: randomUUID(), environmentId, ...(threadId === undefined ? {} : { threadId }) },
  });
}

export function CreateTopicProjectDialogHost() {
  const request = useRequest((state) => state.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <CreateTopicProjectDialog request={request} close={close} />
    </DialogWindow>
  );
}

function CreateTopicProjectDialog(props: {
  readonly request: Request;
  readonly close: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, threadId } = props.request;
  const [name, setName] = useState("");
  const [context, setContext] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submissionRef = useRef<NewTopicProjectSubmission | null>(null);
  const inFlightRef = useRef(false);
  const createProject = useCreateTopicProject();
  const setThread = useTopicProjectAction(topicProjectCommands.setThread);
  const moveToCaptain = useMoveToCaptain();
  const canEdit = useCanEditTopicProjects(environmentId);

  const fileThread = async (id: ThreadId, slug: string, captainId: ThreadId | null) => {
    const filed = await setThread(
      { environmentId, input: { slug, threadId: id, action: "assign" } },
      gt`Could not add the chat to the project`,
    );
    const threadRef = scopeThreadRef(environmentId, id);
    const thread = readThreadShell(threadRef);
    if (filed === null || captainId === null || !thread) return;
    const captain = { environmentId, id: captainId, title: filed.name };
    if (captainsFor([thread], [captain]).length > 0) moveToCaptain([threadRef], { to: captainId });
  };

  const submit = async () => {
    // A second submit can land before the button draws as disabled.
    if (inFlightRef.current || !canEdit) return;
    const submission = newTopicProjectSubmission(
      { name, context },
      submissionRef.current,
      randomUUID,
    );
    if (submission === null) return;
    submissionRef.current = submission;
    inFlightRef.current = true;
    setSaving(true);
    setError(null);
    const result = await createProject(environmentId, submission);
    if ("error" in result) {
      inFlightRef.current = false;
      setSaving(false);
      setError(result.error);
      return;
    }
    const { coordinatorThreadId, slug } = result.project;
    if (threadId !== undefined) await fileThread(threadId, slug, coordinatorThreadId);
    props.close();
    if (coordinatorThreadId === null) {
      // A server from before captains greeted makes the project alone; its page starts the chat.
      void navigate({
        to: "/topic-projects/$environmentId/$slug",
        params: { environmentId, slug },
      });
    } else {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, coordinatorThreadId)),
      });
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.close();
      }}
    >
      <DialogPopup>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>New project</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5">
              <Label htmlFor="topic-project-name">
                <T>Name</T>
              </Label>
              <Input
                id="topic-project-name"
                autoFocus
                required
                autoComplete="off"
                maxLength={200}
                readOnly={saving}
                value={name}
                placeholder={gt`API performance`}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="topic-project-context">
                <T>
                  What do you want to work on?
                  <span className="font-normal text-muted-foreground">(optional)</span>
                </T>
              </Label>
              <Textarea
                id="topic-project-context"
                rows={4}
                maxLength={PROVIDER_SEND_TURN_MAX_INPUT_CHARS}
                readOnly={saving}
                value={context}
                placeholder={gt`Redesign onboarding so more new users finish setup`}
                onChange={(event) => setContext(event.target.value)}
              />
            </div>
            {error === null ? null : (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={props.close}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              aria-busy={saving}
              disabled={saving || !canEdit || name.trim() === ""}
            >
              {saving ? <Spinner /> : null}
              <T>Create project</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
