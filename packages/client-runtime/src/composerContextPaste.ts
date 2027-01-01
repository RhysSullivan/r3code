import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextId, ComposerContextRecord } from "@t3tools/contracts/composerContext";
import type { ComposerContextClipboardFragment } from "@t3tools/contracts/composerContextClipboard";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  decodeComposerContextClipboardHtml,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import {
  formatComposerContextReference,
  reidentifyComposerContext,
  replaceComposerContextReferences,
  threadLinkContextReferences,
} from "@t3tools/shared/composerContextReferences";

import { referencedComposerContext } from "./state/queuedMessage.ts";

export interface CopiedComposerContext {
  /** The pasted text, its references renamed to the records' new ids. */
  readonly text: string;
  /** The records that the text names. */
  readonly records: ReadonlyArray<ComposerContextRecord>;
  /** Where the attachments among the records are stored. */
  readonly environmentId: EnvironmentId;
}

/** What pasted text brings along for a composer; null for text without any context. */
export function readCopiedComposerContext(
  clipboard: { readonly text: string; readonly fragment: string; readonly html: string },
  options: {
    readonly threadTitle: (ref: ScopedThreadRef) => string | undefined;
    /** The chip id for a thread the text links to, or none to keep the link as written. */
    readonly acceptThreadLink: Parameters<typeof threadLinkContextReferences>[3];
    readonly createId: (record: ComposerContextRecord) => string;
  },
): CopiedComposerContext | null {
  const copied =
    decodeComposerContextFragment(clipboard.fragment) ??
    decodeComposerContextClipboardHtml(clipboard.html);
  const threads = threadLinkContextReferences(
    clipboard.text,
    copied?.records ?? [],
    options.threadTitle,
    options.acceptThreadLink,
  );
  const environmentId = copied?.source.environmentId ?? threads.records[0]?.environmentId;
  if (environmentId === undefined) return null;
  const threadIds = new Set<ComposerContextId>(threads.records.map((thread) => thread.contextId));
  const selected = referencedComposerContext(threads.text, {
    version: 1,
    records: [
      ...(copied?.records ?? []).filter((record) => !threadIds.has(record.contextId)),
      ...threads.records,
    ],
  });
  const { text, context } = reidentifyComposerContext(
    threads.text,
    selected?.records ?? [],
    options.createId,
  );
  return { text, records: context.records, environmentId };
}

/**
 * Attaches T3 context metadata when a copied selection includes a context reference backed by
 * `fragment`, canonicalizing matched link labels to their record labels. Selections without
 * matching records leave the native clipboard untouched.
 */
export function writeCopiedSelectionComposerContext(
  event: { readonly format: string; readonly text: string },
  fragment: ComposerContextClipboardFragment,
  attach: (text: string, fragment: ComposerContextClipboardFragment, expectedText: string) => void,
): boolean {
  if (event.format === "imageUrls") return false;
  const recordById = new Map(fragment.records.map((record) => [record.contextId, record]));
  let matched = false;
  const canonical = replaceComposerContextReferences(event.text, (reference) => {
    const record = recordById.get(reference.contextId);
    if (!record) return reference.source;
    matched = true;
    return formatComposerContextReference({ ...reference, label: record.label });
  });
  if (!matched) return false;
  attach(canonical, fragment, event.text);
  return true;
}
