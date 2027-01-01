import {
  readAloudHighlights,
  readAloudSelectionSource,
  type ReadAloudShown,
  readAloudTapSource,
} from "@t3tools/client-runtime/read-aloud-shown";
import type { T3MarkdownView } from "app-t3markdown";
import { msg } from "gt-i18n";
import { createContext, type RefObject, useContext, useLayoutEffect } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { hasNative, type WithNative } from "../../lib/nativeParts.ts";
import { readPreferences } from "../../state/preferences.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { readAloudController } from "./playback.ts";
import { followReadAloudLine } from "./readAloudFollow.ts";

/** The message that the Markdown below it belongs to. Keep its identity while a reply streams. */
export interface ReadAloudMessage {
  readonly id: string;
  /** All of a finished reply, to read from a selection; null while it can't be. */
  readonly markdown: string | null;
  readonly windowsDrivePaths: boolean | undefined;
}

export const ReadAloudMessageContext = createContext<ReadAloudMessage | null>(null);

/** Shows `title` and the error when reading message `id` failed. */
export function alertReadAloudError(id: string, title: string): void {
  const result = readAloudController.getSnapshot();
  if (result.id === id && result.status === "error") alert(title, result.error ?? "");
}

const shownTexts = new WeakMap<
  T3MarkdownView,
  { readonly content: string; readonly shown: ReadAloudShown }
>();

/** The text `view` shows, read again once its `content` changed. */
function shownText(
  view: WithNative<T3MarkdownView, "renderedText">,
  content: string,
): ReadAloudShown {
  const known = shownTexts.get(view);
  if (known?.content === content) return known.shown;
  const shown = JSON.parse(view.renderedText()) as ReadAloudShown;
  shownTexts.set(view, { content, shown });
  return shown;
}

function showTints(
  view: WithNative<T3MarkdownView, "highlightsJson">,
  tints: ReturnType<typeof readAloudHighlights>,
): void {
  view.highlightsJson = tints.length > 0 ? JSON.stringify(tints) : "";
}

/**
 * Tints what is read in the text that `view` shows and keeps it in view; a tap reads from a word,
 * and a selection of a finished reply reads from there. `content` changes whenever the shown text
 * can. The tint goes straight to the view: a render for each spoken word would be too much.
 */
export function useReadAloudText(
  view: RefObject<T3MarkdownView | null>,
  content: string,
  math: boolean,
): void {
  const message = useContext(ReadAloudMessageContext);
  const { appearance } = useTheme();
  const m = useMessages();
  const id = message?.id;
  useLayoutEffect(() => {
    const shownIn = view.current;
    if (shownIn === null || id === undefined) return;
    if (
      !hasNative(
        shownIn,
        "renderedText",
        "highlightsJson",
        "setOnHighlightLayout",
        "setOnTextPress",
      )
    )
      return;
    const reportError = () => alertReadAloudError(id, m(msg("Could not read aloud")));

    let tinted = false;
    const tint = () => {
      const position = readAloudController.getHighlight();
      const markdown = position?.id === id ? readAloudController.getReadingMarkdown(id) : undefined;
      const tints =
        position === null || markdown === undefined
          ? []
          : readAloudHighlights(markdown, shownText(shownIn, content), position, {
              math,
              appearance,
            });
      if (tints.length === 0 && !tinted) return;
      tinted = tints.length > 0;
      showTints(shownIn, tints);
    };

    let reading = false;
    // Only while the reply is read, so taps elsewhere keep their native behavior.
    const bindReading = () => {
      const next = readAloudController.isReading(id);
      if (next === reading) return;
      reading = next;
      shownIn.setOnHighlightLayout(
        reading ? (y, height) => followReadAloudLine(id, y, height) : undefined,
      );
      shownIn.setOnTextPress(
        reading
          ? (index, text) => {
              const markdown = readAloudController.getReadingMarkdown(id);
              if (markdown === undefined) return;
              const place = readAloudTapSource(
                markdown,
                shownText(shownIn, content),
                { text, index },
                { math },
              );
              const moved = !place
                ? null
                : place.word
                  ? readAloudController.seek(id, place.from)
                  : readAloudController.jump(id, place.from);
              void moved?.then(reportError);
            }
          : undefined,
      );
    };

    bindReading();
    tint();
    const unsubscribe = readAloudController.subscribe(bindReading);
    const unsubscribeHighlight = readAloudController.subscribeHighlight(tint);
    return () => {
      unsubscribe();
      unsubscribeHighlight();
      if (tinted) showTints(shownIn, []);
      if (reading) {
        shownIn.setOnHighlightLayout(undefined);
        shownIn.setOnTextPress(undefined);
      }
    };
  }, [view, id, content, math, appearance, m]);

  const markdown = message?.markdown ?? null;
  const windowsDrivePaths = message?.windowsDrivePaths;
  useLayoutEffect(() => {
    const shownIn = view.current;
    if (shownIn === null || id === undefined || markdown === null) return;
    if (!hasNative(shownIn, "renderedText", "setOnReadFromSelection")) return;
    shownIn.setOnReadFromSelection(m(msg("Read from here")), (start, text) => {
      const shown = shownText(shownIn, content);
      const from = readAloudSelectionSource(markdown, shown, { text, start }, { math });
      void readAloudController
        .start(
          id,
          markdown,
          readPreferences().readAloud,
          from ?? undefined,
          from !== null,
          undefined,
          { windowsDrivePaths },
        )
        .then(() => alertReadAloudError(id, m(msg("Could not read aloud"))));
    });
    return () => shownIn.setOnReadFromSelection("", undefined);
  }, [view, id, markdown, windowsDrivePaths, content, math, m]);
}
