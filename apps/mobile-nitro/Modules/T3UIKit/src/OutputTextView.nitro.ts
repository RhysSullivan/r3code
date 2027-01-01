import { iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/OutputTextView";

/**
 * Selectable monospaced text in many colors that scrolls by itself: what a tool was called with
 * and what it printed. One view for any length, where a Text per color would be thousands.
 */
@iOS({ language: "swift", implementation: { className: "HybridOutputTextView" } })
export declare class OutputTextView extends View {
  public constructor();

  /**
   * The text as a JSON array of `{ text, style?, gap? }`. `style` is what terminalOutputSpans
   * gives, `gap` the space in points above the paragraph that the span starts.
   */
  spansJson: string;
  /** A CSS color for spans that name none. */
  color: string;
  /** A font's PostScript name; any other name takes the system's monospaced font. */
  fontName: string;
  fontSize: number;
  lineHeight: number;
  /** The view is as high as its text up to this, and scrolls beyond. */
  maxHeight: number;
  /** Shows new text at the end as it comes, unless the user scrolled away from there. */
  followsEnd: boolean;
  /** Without it no line breaks, and the view asks for the width of its longest one. */
  wraps: boolean;
  /** Takes touches to select and scroll; else they go to the views around it. */
  isInteractive: boolean;
}
