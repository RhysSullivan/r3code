import {
  readAloudShownText,
  readAloudSourceAtShown,
  readAloudTapAtShown,
  type ReadAloudPosition,
  type ReadAloudShownOptions,
} from "@t3tools/shared/read-aloud";

/** The text a native Markdown view shows, and the blocks it lays that out in. */
export interface ReadAloudShown {
  readonly text: string;
  readonly blocks: ReadonlyArray<{
    readonly start: number;
    readonly end: number;
    readonly kind: "text" | "code" | "table";
  }>;
}

/** The web's `--read-aloud-block` and `--read-aloud-word`: its info blue at these strengths. */
const READ_ALOUD_TINT = {
  light: { block: "#3B82F617", word: "#3B82F652" },
  dark: { block: "#3B82F638", word: "#3B82F68C" },
};

// Built on the first word read in a view, not for every reply on screen, and kept per render.
const locators = new WeakMap<
  ReadAloudShown,
  {
    readonly markdown: string;
    readonly math: boolean;
    readonly locate: ReturnType<typeof readAloudShownText>;
  }
>();
function locator(markdown: string, shown: ReadAloudShown, math: boolean) {
  const cached = locators.get(shown);
  if (cached?.markdown === markdown && cached.math === math) return cached.locate;
  const locate = readAloudShownText(markdown, shown.text, { math });
  locators.set(shown, { markdown, math, locate });
  return locate;
}

/**
 * What to tint in `shown` while `position` of `markdown` is read, the word last. `markdown` is all
 * the text read, which can be more than this view shows.
 */
export function readAloudHighlights(
  markdown: string,
  shown: ReadAloudShown,
  position: ReadAloudPosition,
  options: { readonly math: boolean; readonly appearance: "light" | "dark" },
) {
  const { block, word } = locator(markdown, shown, options.math)(position);
  // Code blocks and tables are tinted whole, so only the paragraph tint marks them.
  const opaque = shown.blocks.some(
    (entry) =>
      entry.kind !== "text" && word !== null && word.start < entry.end && word.end > entry.start,
  );
  const tint = READ_ALOUD_TINT[options.appearance];
  return [
    ...(block ? [{ ...block, color: tint.block, borderRadius: 4 }] : []),
    ...(word && !opaque ? [{ ...word, color: tint.word, borderRadius: 4, padding: 1 }] : []),
  ];
}

/**
 * Where `text`, at `index` of one of the view's blocks, sits in the whole text the view shows.
 * Taps and selections report places in the block they are in, which is found first.
 */
function shownOffset(shown: ReadAloudShown, text: string, index: number) {
  const block = shown.blocks.find((entry) => shown.text.slice(entry.start, entry.end) === text);
  const start = block ? block.start : shown.text.indexOf(text);
  return start === -1 ? null : start + index;
}

/**
 * Where a tap on a reply reads from: the tapped word, or the block of a line whose tapped part
 * matches no word, such as a formula. Null when nothing on the line is read.
 */
export function readAloudTapSource(
  markdown: string,
  shown: ReadAloudShown,
  tap: { readonly text: string; readonly index: number },
  options: ReadAloudShownOptions = {},
) {
  if (!tap.text) return null;
  const at = shownOffset(shown, tap.text, tap.index);
  return at === null ? null : readAloudTapAtShown(markdown, shown.text, at, options);
}

/** The markdown offset a selection reads from: the first word at or after its start, or null. */
export function readAloudSelectionSource(
  markdown: string,
  shown: ReadAloudShown,
  selection: { readonly text: string; readonly start: number },
  options: ReadAloudShownOptions = {},
) {
  if (!selection.text) return null;
  // The selection is reported within its block, so the block it is in is the one holding it there.
  const block = shown.blocks.find(
    (entry) =>
      shown.text.slice(entry.start + selection.start).startsWith(selection.text) &&
      entry.start + selection.start < entry.end,
  );
  const at = block ? block.start + selection.start : shown.text.indexOf(selection.text);
  return at === -1 ? null : readAloudSourceAtShown(markdown, shown.text, at, options);
}
