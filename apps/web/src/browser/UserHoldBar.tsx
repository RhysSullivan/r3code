import type {
  PreviewStreamControl,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { T } from "gt-react";
import { LockIcon } from "lucide-react";

import { Button } from "~/components/ui/button";

/** Above a page only the user sees: which site it is, what to do there, and the two ways out. */
export function UserHoldBar(props: {
  readonly hold: { readonly site: string; readonly reason: string };
  readonly control: PreviewStreamControl | null;
  readonly onInput: (input: PreviewStreamInput) => void;
}) {
  const elsewhere = props.control?.controller === "another-viewer";
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2 py-1">
      <div className="min-w-48 flex-1">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <LockIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 break-all" dir="ltr">
            {props.hold.site}
          </span>
        </p>
        <p className="text-sm">{props.hold.reason}</p>
        <p className="text-xs text-muted-foreground">
          <T>Only you see this page. With Done, the agent gets this tab, signed in as you.</T>
        </p>
      </div>
      {elsewhere ? (
        <Button size="sm" variant="outline" onClick={() => props.onInput({ type: "takeControl" })}>
          <T>Use it here</T>
        </Button>
      ) : (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={props.control === null}
            onClick={() => props.onInput({ type: "cancelHold" })}
          >
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            disabled={props.control === null}
            onClick={() => props.onInput({ type: "handBack" })}
          >
            <T>Done</T>
          </Button>
        </div>
      )}
    </div>
  );
}
