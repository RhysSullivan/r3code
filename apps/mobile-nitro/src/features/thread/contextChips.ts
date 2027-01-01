import { useAtomValue } from "@effect/atom-react";
import {
  pastedSecretReferenceFiles,
  secretRequestPrivacyNote,
} from "@t3tools/client-runtime/secret-request";
import { referencedComposerContext } from "@t3tools/client-runtime/state/queued-message";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  formatComposerContextHref,
  formatComposerContextReference,
  parseComposerContextHref,
} from "@t3tools/shared/composerContextReferences";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { useMemo } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { useTheme } from "../../ui/theme.ts";
import { canCopyWithContext, copyWithContext, impactHaptic, showAlert } from "../../ui/uikit.ts";
import { openAttachment } from "../files/openAttachment.ts";
import { openMentionedProject } from "../topicProjects/openMentionedProject.ts";
import { openContextSheet } from "./AssistantCitationSheet.tsx";
import { knownRecord } from "./composerChips.ts";
import { contextChipEntries } from "./contextChips.logic.ts";
import { recordAttachment, recordPictures } from "./contextAttachments.ts";
import { openThreadLink, type MessageLinks, useThreadLinkPress } from "./MessageMarkdown.tsx";
import { threadChipIconsAtom, threadChipIconsKey } from "./threadChipIcons.ts";
import { messageChipColor, messageTextColor } from "./threadLinkChips.logic.ts";

/**
 * What a sent message's context references look like and open, as in apps/mobile: a file in the
 * viewer, a thread or a project's chat, an attachment, else a sheet with what was attached. Mount
 * it only for a message that `hasContextChips`; it follows the icons of the threads it names.
 */
export function useContextChips(
  threadRef: ScopedThreadRef,
  source: string,
  records: ReadonlyArray<ComposerContextRecord>,
): MessageLinks {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const openLink = useThreadLinkPress(threadRef);
  const { regular, medium } = useAppearanceTypography().nativeUiFonts;
  const threadIcons = useAtomValue(
    threadChipIconsAtom(
      threadChipIconsKey(
        theme.appearance,
        records.flatMap((entry) => {
          const record = knownRecord(entry);
          return record?.kind === "thread"
            ? [
                {
                  url: formatComposerContextHref("thread", record.contextId),
                  environmentId: record.environmentId,
                  threadId: record.threadId,
                },
              ]
            : [];
        }),
      ),
    ),
  );
  return useMemo(() => {
    const body = messageTextColor(theme, "userBubble");
    const entries = contextChipEntries({
      source,
      records,
      color: (accent) => (accent === "" ? body : messageChipColor(theme, accent, body)),
      fontFamily: medium === regular ? "" : medium,
      threadIcons,
      resolve: m,
      locale,
    });
    const open = (url: string) => {
      const reference = parseComposerContextHref(url);
      if (reference === null) return false;
      if (reference.kind === "secret") {
        const secret = pastedSecretReferenceFiles(source)[Number(reference.contextId)];
        if (secret !== undefined) {
          void showAlert(secret.name, secretRequestPrivacyNote({ delivery: "file" }, m));
        }
        return true;
      }
      const found = records.find((record) => record.contextId === reference.contextId);
      const record = found && knownRecord(found);
      if (record?.kind === "mention") openLink(record.path);
      else if (record?.kind === "thread") openThreadLink(navigation, threadRef, record);
      else if (record?.kind === "project") openMentionedProject(navigation, threadRef, record);
      else if (record?.kind === "image" || record?.kind === "file") {
        openAttachment(navigation, threadRef, recordAttachment(record), recordPictures(records));
      } else {
        openContextSheet({
          label: found?.label ?? m(msg("Context unavailable")),
          record: found,
          records,
          threadRef,
          navigation,
          openLink,
        });
      }
      return true;
    };
    const recordOf = (url: string) => {
      const contextId = parseComposerContextHref(url)?.contextId;
      return records.find((record) => record.contextId === contextId);
    };
    return {
      linksJson: JSON.stringify(entries),
      menusJson: JSON.stringify(
        entries.map(({ url }) => ({
          url,
          items: [
            { id: "open-context", label: m(msg("Open context")), icon: "arrow.up.right.square" },
            ...(recordOf(url) === undefined || !canCopyWithContext()
              ? []
              : [{ id: "copy-context", label: m(msg("Copy context")), icon: "doc.on.doc" }]),
          ],
        })),
      ),
      open,
      copy: (url) => {
        const reference = parseComposerContextHref(url);
        const record = recordOf(url);
        if (reference === null || record === undefined) return;
        const text = formatComposerContextReference({ ...reference, label: record.label });
        copyWithContext(text, {
          version: 1,
          source: { environmentId: threadRef.environmentId },
          // An annotation brings its screenshot along.
          records: referencedComposerContext(text, { version: 1, records })?.records ?? [record],
        });
        impactHaptic();
      },
      ...(records.length === 0
        ? {}
        : {
            clipboard: {
              version: 1 as const,
              source: { environmentId: threadRef.environmentId },
              records,
            },
          }),
    };
  }, [
    theme,
    source,
    records,
    medium,
    regular,
    threadIcons,
    m,
    locale,
    openLink,
    navigation,
    threadRef,
  ]);
}
