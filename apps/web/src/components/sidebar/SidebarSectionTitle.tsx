import { useGT } from "gt-react";
import { HistoryIcon, PlusIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** The name of a section of the sidebar, which folds it, and what there is to do with all of it. */
export function SidebarSectionTitle(props: {
  readonly children: ReactNode;
  /** How many in it wait for the user, already short. */
  readonly count?: string | null | undefined;
  /** What a screen reader says in place of the name and the count. */
  readonly label?: string | undefined;
  /** Undefined when there is nothing to fold. */
  readonly expanded: boolean | undefined;
  readonly onToggle: () => void;
  readonly action: ReactNode;
}) {
  return (
    <div className="flex items-center gap-0.5 pe-1">
      <div className="min-w-0 flex-1">
        <CollapsibleSectionHeader
          aria-label={props.label}
          expanded={props.expanded}
          onClick={props.onToggle}
        >
          {props.children}
          {props.count == null ? null : (
            <span className="ms-1.5 font-normal tabular-nums">{props.count}</span>
          )}
        </CollapsibleSectionHeader>
      </div>
      {props.action}
    </div>
  );
}

export function SidebarSectionAction(props: {
  readonly label: string;
  /** What the tooltip says, when that is more than the label. */
  readonly tooltip?: ReactNode;
  readonly disabled?: boolean;
  /** For one that stays on until the next click. */
  readonly pressed?: boolean;
  /** Adds to the section unless it says otherwise. */
  readonly icon?: ReactNode;
  readonly onClick: (event: ReactMouseEvent) => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={props.label}
          aria-pressed={props.pressed}
          disabled={props.disabled}
          onClick={props.onClick}
        />
      }
      label={props.tooltip ?? props.label}
    >
      {props.icon ?? <PlusIcon />}
    </SharedTooltipTrigger>
  );
}

/** Puts what the user snoozed and settled in place of the section's list, and back. */
export function SidebarPutAwayAction(props: {
  readonly isShown: boolean;
  readonly backLabel: string;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <SidebarSectionAction
      label={props.isShown ? props.backLabel : gt`Snoozed and settled`}
      pressed={props.isShown}
      icon={<HistoryIcon className={props.isShown ? "text-foreground" : undefined} />}
      onClick={props.onToggle}
    />
  );
}

/** Snoozed or Settled, above the rows that are. */
export function SidebarPutAwayHeading(props: { readonly children: ReactNode }) {
  return <h3 className="px-2 pt-2 pb-1 text-xs text-muted-foreground/70">{props.children}</h3>;
}
