import type { ResponsibilityStatus } from "@t3tools/contracts/responsibility";

import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";

/** Only what waits for the user, or was missed, has a color. */
const SYMBOLS: Record<
  ResponsibilityStatus,
  { readonly name: AppSymbolName; readonly tint: string | null }
> = {
  not_picked_up: { name: "exclamationmark.circle.fill", tint: "accent-warning-foreground" },
  in_progress: { name: "circle.inset.filled", tint: null },
  built: { name: "circle.dashed", tint: null },
  not_started: { name: "circle", tint: null },
  done: { name: "checkmark.circle", tint: null },
  dropped: { name: "slash.circle", tint: null },
};

/** Its text always stands beside it. */
export function ResponsibilityStatusSymbol(props: {
  readonly status: ResponsibilityStatus;
  readonly tintColorClassName?: string;
  readonly size?: number;
}) {
  const { name, tint } = SYMBOLS[props.status];
  return (
    <SymbolView
      name={name}
      size={props.size ?? 15}
      tintColorClassName={tint ?? props.tintColorClassName ?? "accent-icon-muted"}
      type="monochrome"
    />
  );
}
