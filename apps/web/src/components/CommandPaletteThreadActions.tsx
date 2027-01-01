import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  CopyIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  HashIcon,
  type LucideIcon,
  ListTreeIcon,
  UngroupIcon,
  MailOpenIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  MonitorUpIcon,
  PinIcon,
  PinOffIcon,
  RefreshCwIcon,
  ShipWheelIcon,
  SquareArrowDownLeftIcon,
  SquareArrowOutUpRightIcon,
  TimerIcon,
  Trash2Icon,
} from "lucide-react";

import { useThreadActionMenu } from "../hooks/useThreadActionMenu";
import { readActivityMenu } from "../lib/sidebarActivity";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { THREAD_ACTION_SHORTCUTS, type ThreadActionMenuId } from "./threadActionMenu.logic";

const ICONS: Record<string, LucideIcon> = {
  "list-tree": ListTreeIcon,
  ungroup: UngroupIcon,
  archive: ArchiveIcon,
  "circle-check": CircleCheckIcon,
  clock: ClockIcon,
  copy: CopyIcon,
  folder: FolderIcon,
  "folder-plus": FolderPlusIcon,
  "git-branch": GitBranchIcon,
  hash: HashIcon,
  "mail-open": MailOpenIcon,
  "message-square": MessageSquareIcon,
  "message-square-plus": MessageSquarePlusIcon,
  "monitor-up": MonitorUpIcon,
  pin: PinIcon,
  "pin-off": PinOffIcon,
  "refresh-cw": RefreshCwIcon,
  "ship-wheel": ShipWheelIcon,
  "square-arrow-down-left": SquareArrowDownLeftIcon,
  "square-arrow-out-up-right": SquareArrowOutUpRightIcon,
  timer: TimerIcon,
  trash: Trash2Icon,
};

// The palette has its own rows for these, and no inline title editor for rename.
const SKIPPED: ReadonlySet<ThreadActionMenuId> = new Set([
  "rename",
  "project-settings",
  "copy-thread",
]);

const SEARCH_TERMS: Partial<Record<ThreadActionMenuId, ReadonlyArray<string>>> = {
  popout: ["popout", "pop out", "detach", "window", "new window", "main window"],
};

type PaletteItem = CommandPaletteActionItem | CommandPaletteSubmenuItem;

/** A menu's entries as palette rows. */
function toPaletteItems<Id extends string>(
  menu: {
    readonly items: ReadonlyArray<ContextMenuItem<Id>>;
    readonly run: (id: Id) => Promise<void>;
  },
  options: {
    readonly prefix: string;
    readonly shortcutOf: (id: Id) => KeybindingCommand | undefined;
    readonly searchTermsOf: (id: Id) => ReadonlyArray<string>;
    readonly isSkipped: (id: Id) => boolean;
  },
): Array<PaletteItem> {
  const toPaletteItem = (item: ContextMenuItem<Id>): PaletteItem | null => {
    if (options.isSkipped(item.id)) return null;
    const Icon = item.icon ? ICONS[item.icon] : undefined;
    const shared = {
      value: `${options.prefix}:${item.id}`,
      searchTerms: [...options.searchTermsOf(item.id)],
      title: item.label,
      icon: Icon ? <Icon className={ITEM_ICON_CLASS} /> : null,
      ...(item.detail ? { description: item.detail } : {}),
      ...(item.disabled ? { disabled: true } : {}),
    };
    if (item.children) {
      // Palette search lists children directly, so they inherit the parent's disabled state.
      const children = item.children.flatMap(
        (child) => toPaletteItem(item.disabled ? { ...child, disabled: true } : child) ?? [],
      );
      if (children.length === 0) return null;
      return {
        ...shared,
        kind: "submenu",
        addonIcon: Icon ? <Icon className={ADDON_ICON_CLASS} /> : null,
        groups: [{ value: shared.value, label: item.label, items: children }],
      };
    }
    const shortcutCommand = options.shortcutOf(item.id);
    return {
      ...shared,
      kind: "action",
      ...(shortcutCommand ? { shortcutCommand } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.checked
        ? {
            titleTrailingContent: (
              <CheckIcon className="ms-auto size-4 shrink-0 text-muted-foreground/70" />
            ),
          }
        : {}),
      run: () => menu.run(item.id),
    };
  };
  return menu.items.flatMap((item) => toPaletteItem(item) ?? []);
}

/** The open thread's menu actions (settle, pin, snooze, archive...) as palette rows. */
export function useCommandPaletteThreadActions(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly projectCwd: string | null;
}): Array<PaletteItem> {
  const gt = useGT();
  const { readMenu } = useThreadActionMenu({ ...input, canShareWithGuest: false });
  const menu = readMenu();
  // The notification the user has open takes the key that settles a thread.
  const message = readActivityMenu();
  const names: Record<string, string> = {
    settle: gt`Settle notification`,
    unsettle: gt`Un-settle notification`,
    snooze: gt`Snooze notification`,
    wake: gt`Wake notification now`,
  };
  const settles = (id: string) => id === "settle" || id === "unsettle";
  return [
    ...(message === null
      ? []
      : toPaletteItems(
          {
            ...message,
            items: message.items.map((item) => ({ ...item, label: names[item.id] ?? item.label })),
          },
          {
            prefix: "activity-action",
            shortcutOf: (id) => (id === message.key ? "thread.settle" : undefined),
            searchTermsOf: () => ["notification", "activity", "resolve", "message"],
            isSkipped: () => false,
          },
        )),
    ...(menu
      ? toPaletteItems(menu, {
          prefix: "thread-action",
          shortcutOf: (id) =>
            (message !== null && settles(id)) || (id === "mark-unread" && !menu.canToggleUnread)
              ? undefined
              : THREAD_ACTION_SHORTCUTS[id],
          searchTermsOf: (id) => SEARCH_TERMS[id] ?? [],
          isSkipped: (id) => SKIPPED.has(id),
        })
      : []),
  ];
}
