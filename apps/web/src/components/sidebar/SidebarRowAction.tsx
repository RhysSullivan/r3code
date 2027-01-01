import { AlarmClockOffIcon, CheckIcon, Undo2Icon } from "lucide-react";
import type { MouseEventHandler, PointerEventHandler } from "react";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const ICONS = {
  settle: <CheckIcon className="size-3.5" />,
  unsettle: <Undo2Icon className="size-3.5" />,
  wake: <AlarmClockOffIcon className="size-3" />,
};

/** Settles a notification or a thread from its row, or brings it back. */
export function SidebarRowAction(props: {
  readonly action: keyof typeof ICONS;
  /** Names what it is for. */
  readonly label: string;
  /** The row it belongs to, for the arrow keys. */
  readonly row?: string;
  readonly onClick: MouseEventHandler;
  readonly onPointerDown?: PointerEventHandler;
}) {
  return (
    <SharedTooltipTrigger
      side="right"
      render={
        <button
          type="button"
          aria-label={props.label}
          data-sidebar-action-for={props.row}
          onClick={props.onClick}
          onPointerDown={props.onPointerDown}
          className="inline-flex cursor-pointer items-center rounded-md bg-transparent px-1.5 text-muted-foreground hover:text-foreground"
        />
      }
      label={props.label}
    >
      {ICONS[props.action]}
    </SharedTooltipTrigger>
  );
}
