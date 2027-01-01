import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import {
  collectComposerContextReferences,
  formatComposerContextHref,
} from "@t3tools/shared/composerContextReferences";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { resolveMarkdownFileIcon } from "@t3tools/shared/markdownFileIcon";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import { type MarkdownLinkEntry, markdownLinkPill } from "../markdown/markdownDocument.ts";
import {
  contextChipLook,
  contextRecordFileName,
  contextSizeDetail,
  knownRecord,
} from "./composerChips.ts";

/** The chips of one message: what it carries by reference, then the keys saved out of it. */
export function contextChipEntries(input: {
  readonly source: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly color: (accent: string) => string;
  readonly fontFamily: string;
  readonly threadIcons: ReadonlyMap<string, string>;
  readonly resolve: MessageResolver;
  readonly locale: string;
}): ReadonlyArray<MarkdownLinkEntry> {
  const entries = new Map<string, MarkdownLinkEntry>();
  const add = (kind: string, contextId: string, label: string) => {
    const url = formatComposerContextHref(kind, ComposerContextId.make(contextId));
    if (entries.has(url)) return;
    const found = input.records.find((record) => record.contextId === contextId);
    const record = found && knownRecord(found);
    const look = contextChipLook(kind, record);
    const size = contextSizeDetail(record, input.resolve, input.locale);
    const color = input.color(look.accent);
    const threadIcon = input.threadIcons.get(url);
    const pill =
      found === undefined && kind !== "secret"
        ? input.resolve(msg`${{ label }} (unavailable)`)
        : record !== undefined && size !== ""
          ? `${record.label} · ${size}`
          : null;
    entries.set(url, {
      url,
      color,
      ...(input.fontFamily === "" ? {} : { fontFamily: input.fontFamily }),
      ...(threadIcon !== undefined
        ? { icon: threadIcon }
        : look.icon === null
          ? {
              icon: `file-icons/pierre_${resolveMarkdownFileIcon(contextRecordFileName(record))}.png`,
            }
          : { icon: `context-chip-icons/${look.icon}.png`, iconTint: color }),
      // A link with its own words wraps like text; a pill is one unbreakable box.
      ...(pill === null ? {} : { pill: markdownLinkPill(pill) }),
    });
  };
  for (const reference of collectComposerContextReferences(input.source)) {
    add(reference.kind, reference.contextId, reference.label || reference.kind);
  }
  pastedSecretReferenceFiles(input.source).forEach(({ name }, index) => {
    add("secret", String(index), name);
  });
  return [...entries.values()];
}
