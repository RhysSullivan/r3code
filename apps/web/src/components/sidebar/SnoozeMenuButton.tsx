import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { ClockIcon } from "lucide-react";
import {
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
} from "react";

import { cn } from "../../lib/utils";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { AlarmClockFilledIcon } from "../Icons";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Snoozes a row of the sidebar until a time the user picks. */
export function SnoozeMenuButton(props: {
  /** Names what it snoozes. */
  label: string;
  /** False until the row is hovered or focused, so resting rows mount no menu. */
  prepare?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  timestampFormat: TimestampFormat;
  environmentId: EnvironmentId;
  /** Set while the thread shows Woke: the button turns into the Woke alarm and the menu leads with Dismiss. */
  onDismissWoke: (() => void) | null;
}) {
  const { open, onOpenChange, onSnooze, timestampFormat, environmentId, onDismissWoke, label } =
    props;
  const gt = useGT();
  const messages = useMessages();
  // Keep a native tab stop in every row. A reverse Tab or direct focus can
  // land on the button before the row has ever been hovered or focused.
  const transferFocus = useRef(false);
  const ready = props.prepare !== false || open;
  // Attach only to the prepared trigger so cold rows need no layout effect.
  const restoreFocus = (button: HTMLButtonElement | null) => {
    if (!button || !transferFocus.current) return;
    transferFocus.current = false;
    const doc = button.ownerDocument;
    if (!doc.activeElement || doc.activeElement === doc.body) {
      button.focus({ preventScroll: true });
    }
  };
  const button = (
    <button
      type="button"
      ref={ready ? restoreFocus : undefined}
      {...(!ready && {
        "aria-haspopup": "menu" as const,
        "aria-expanded": false,
        onFocus: (event: ReactFocusEvent<HTMLButtonElement>) => {
          const node = event.currentTarget;
          transferFocus.current = node.ownerDocument.activeElement === node;
        },
        onBlur: () => {
          transferFocus.current = false;
        },
        // A press can arrive before pointerover commits. Keep touch taps on
        // the native button through click, without opening on a scroll gesture.
        onPointerDown: (event: ReactPointerEvent) => {
          if (event.pointerType === "touch" || event.button !== 0 || !event.isPrimary) return;
          // Replacing this button can retarget the compatibility mousedown to the
          // row, which dismisses the menu we just opened.
          event.preventDefault();
          event.stopPropagation();
          onOpenChange(true);
        },
        onMouseDown: (event: ReactMouseEvent) => event.preventDefault(),
      })}
      aria-label={onDismissWoke ? gt`Woke from snooze` : label}
      onClick={(event) => {
        event.stopPropagation();
        if (!ready) onOpenChange(true);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs",
        onDismissWoke ? "text-info-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    />
  );
  const trigger = (
    <SharedTooltipTrigger
      render={ready ? <MenuTrigger render={button} /> : button}
      label={onDismissWoke ? gt`Woke from snooze` : label}
    >
      {onDismissWoke ? (
        <AlarmClockFilledIcon className="size-3" />
      ) : (
        <ClockIcon className="size-3" />
      )}
    </SharedTooltipTrigger>
  );
  if (!ready) return trigger;
  const presets = open
    ? // oxlint-disable-next-line react/purity -- Presets are resolved only while the menu is open, so each opening reads a fresh time.
      resolveSnoozePresets(new Date(), timestampFormat, environmentId, messages)
    : [];
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      {trigger}
      <MenuPopup side="bottom" align="end">
        {onDismissWoke ? (
          <>
            <MenuItem
              onClick={(event) => {
                event.stopPropagation();
                onDismissWoke();
              }}
            >
              <T>Dismiss Woke notification</T>
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={(event) => {
              event.stopPropagation();
              const picked = pickSnoozePreset(
                presets,
                preset.id,
                timestampFormat,
                environmentId,
                messages,
              );
              if (picked) onSnooze(picked);
            }}
          >
            {preset.label}
            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
          </MenuItem>
        ))}
        {presets.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async (event) => {
            event.stopPropagation();
            const choice = await requestCustomSnooze();
            if (choice) onSnooze(choice);
          }}
        >
          <T>Custom…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
