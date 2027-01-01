import { CAPTAIN_UNANSWERED_MESSAGE } from "@t3tools/client-runtime/state/captain";
import { T, useMessages } from "gt-react";

import { InlineButton } from "../ui/button";

/** Closes a captain's chat when its turn ended without an answer: its hidden work may say why. */
export function CaptainUnansweredLine(props: { readonly onShowActivity: () => void }) {
  const m = useMessages();
  return (
    <div className="mx-auto flex h-10 w-full max-w-(--chat-content-max-width) items-start px-1 pt-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        {m(CAPTAIN_UNANSWERED_MESSAGE)}
        <InlineButton onClick={props.onShowActivity}>
          <T>Show its activity</T>
        </InlineButton>
      </span>
    </div>
  );
}
