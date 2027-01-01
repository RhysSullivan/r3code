import type { TopicProjectKbStats } from "@t3tools/contracts/topicProject";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { type CapacityTone, resolveTopicProjectCapacity } from "./topicProjects.logic";

const FILL: Record<CapacityTone, string> = {
  ok: "bg-muted-foreground/60",
  warning: "bg-warning",
  full: "bg-destructive",
};

export function TopicProjectCapacityBar({ stats }: { readonly stats: TopicProjectKbStats }) {
  const gt = useGT();
  const { percent, tone, label } = resolveTopicProjectCapacity(stats);
  const text =
    label === null
      ? gt`Less than 1% of project capacity used`
      : gt`${{ percent: label }}% of project capacity used`;
  return (
    <div className="space-y-1.5">
      <div
        role="meter"
        aria-label={gt`Project capacity`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-valuetext={text}
        className="h-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn("h-full rounded-full", FILL[tone], percent > 0 && "min-w-1")}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">{text}</p>
    </div>
  );
}
