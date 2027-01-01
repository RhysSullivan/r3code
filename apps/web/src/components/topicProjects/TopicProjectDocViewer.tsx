import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import { topicProjectDocAtom, type TopicProjectDocTarget } from "../../lib/topicProjects";
import { useEnvironmentQuery } from "../../state/query";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

// A document can be 30 MB; laying all of it out would freeze the page.
const MAX_SHOWN_CHARS = 200_000;

export function TopicProjectDocViewer(props: {
  readonly environmentId: EnvironmentId;
  readonly target: TopicProjectDocTarget;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, target } = props;
  const doc = useEnvironmentQuery(topicProjectDocAtom({ environmentId, input: target }));
  const content = doc.data?.content ?? "";
  const shown = content.slice(0, MAX_SHOWN_CHARS);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{target.fileName}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {doc.data === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              {doc.error ?? gt`Loading…`}
            </p>
          ) : /\.(md|markdown)$/iu.test(target.fileName) ? (
            <ChatMarkdown text={shown} cwd={undefined} parseRawHtml={false} />
          ) : (
            <pre className="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{shown}</pre>
          )}
          {content.length > shown.length ? (
            <p className="text-xs text-muted-foreground">
              <T>Only the start of this file is shown.</T>
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            {gt({ context: "button, closes the dialog" })`Close`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
