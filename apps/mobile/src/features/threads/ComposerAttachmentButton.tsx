import { type PromptStashAction, stashedPrompts } from "@t3tools/client-runtime/state/prompt-stash";
import { useMemo } from "react";
import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import type { ComposerDraft } from "../../state/use-composer-drafts";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { useComposerCamera } from "./ComposerCamera";

const MEDIA_MENU_ACTIONS: MenuAction[] = [
  { id: "camera", title: msg("Take Photo"), image: "camera" },
  { id: "photos", title: msg("Photo Library"), image: "photo" },
];
const FILES_MENU_ACTION: MenuAction = { id: "files", title: msg("Choose Files"), image: "folder" };
const SECRET_MENU_ACTION: MenuAction = { id: "secret", title: msg("Add Secret"), image: "lock" };

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles?: boolean;
  readonly stash?:
    | {
        readonly entries: Readonly<Record<string, ComposerDraft>>;
        readonly hasContent: boolean;
        readonly onAction: (action: PromptStashAction) => void;
      }
    | undefined;
  readonly children?: ReactNode;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
  /** Present when the environment can keep a key out of chat. */
  readonly onAddSecret?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const { camera, captureMedia } = useComposerCamera();
  const stash = props.stash;
  const entries = stash?.entries;
  const prompts = useMemo(
    () =>
      stashedPrompts(
        Object.entries(entries ?? {}).map(([id, { text, attachments }]) => ({
          id,
          text,
          fileNames: attachments.map((file) => file.name),
        })),
      ),
    [entries],
  );
  const label =
    stash && (stash.hasContent || prompts.length > 0)
      ? gt`Attachments and prompt stash`
      : props.children
        ? gt`Add image`
        : gt`Add attachment`;
  const button = props.children ?? (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={props.disabled}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  const mediaActions = [
    ...MEDIA_MENU_ACTIONS,
    ...(props.supportsFiles && props.onPickFiles ? [FILES_MENU_ACTION] : []),
    ...(props.onAddSecret ? [SECRET_MENU_ACTION] : []),
  ];

  const actions: MenuAction[] = mediaActions.map((action) => ({
    ...action,
    title: m(
      action.id === "camera" && props.supportsFiles ? msg("Take Photo or Video") : action.title,
    ),
  }));
  if (stash?.hasContent) {
    actions.push({ id: "stash", title: gt`Stash prompt`, image: "archivebox" });
  }
  if (prompts.length > 0) {
    actions.push({
      id: "prompts",
      title: gt`Stashed prompts (${{ count: prompts.length }})`,
      image: "tray.full",
      subactions: prompts.map(({ id, title }) => ({ id, title })),
    });
  }
  return (
    <>
      {camera}
      {props.disabled ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={actions}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "camera") {
              void props.onPickMedia({ captureMedia });
            } else if (nativeEvent.event === "photos") {
              void props.onPickMedia("library");
            } else if (nativeEvent.event === "files") {
              void props.onPickFiles?.();
            } else if (nativeEvent.event === "secret") {
              props.onAddSecret?.();
            } else if (stash && nativeEvent.event === "stash") {
              stash.onAction({ kind: "stash" });
            } else if (stash) {
              const prompt = prompts.find(({ id }) => id === nativeEvent.event);
              if (!prompt) return;
              const key = prompt.id;
              Dialog.alert(gt`Stashed prompt`, prompt.preview, [
                { text: gt`Cancel`, style: "cancel" },
                {
                  text: gt`Delete`,
                  style: "destructive",
                  onPress: () => stash.onAction({ kind: "delete", key }),
                },
                {
                  text: stash.hasContent ? gt`Swap with current draft` : gt`Restore`,
                  onPress: () => stash.onAction({ kind: "restore", key }),
                },
              ]);
            }
          }}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
