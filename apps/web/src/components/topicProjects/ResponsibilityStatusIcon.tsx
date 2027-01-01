import type { ResponsibilityStatus } from "@t3tools/contracts/responsibility";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { CircleAlertFilledIcon } from "../Icons";

/** What was missed stands out: nobody works on it. */
const ICONS = {
  not_picked_up: { icon: CircleAlertFilledIcon, className: "text-warning" },
  in_progress: { icon: CircleDotIcon, className: "text-info-foreground" },
  built: { icon: CircleDashedIcon, className: "text-success-foreground" },
  not_started: { icon: CircleIcon, className: "text-icon-muted" },
  done: { icon: CircleCheckIcon, className: "text-icon-muted" },
  dropped: { icon: CircleSlashIcon, className: "text-icon-muted" },
} as const;

/** Its text always stands beside it. */
export function ResponsibilityStatusIcon(props: {
  readonly status: ResponsibilityStatus;
  readonly className?: string;
}) {
  const { icon: Icon, className } = ICONS[props.status];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className, props.className)} />;
}
