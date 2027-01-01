/**
 * The text of a <sup> or <sub> number in Unicode script digits, so 10<sup>9</sup> stays distinct
 * from 109 in plain text. Signs can sit on either side, as in 10⁻³ and Ca²⁺, or stand alone when
 * formatting splits them from the digits. Spaces stay in place. Anything else returns null.
 */
export function scriptNumber(tagName: string, text: string): string | null {
  const tag = tagName.toLowerCase();
  if ((tag !== "sup" && tag !== "sub") || !/^\s*[\d+−-][\d+−\s-]*$/u.test(text)) return null;
  const glyphs = tag === "sup" ? "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻" : "₀₁₂₃₄₅₆₇₈₉₊₋";
  return text.replace(/\S/gu, (char) => glyphs[/\d/u.test(char) ? +char : char === "+" ? 10 : 11]!);
}

const SCRIPT_TAG = /^<(\/?)(sup|sub)[\s/>]/i;

/** The script digits of a `<sup>` or `<sub>` pair around `text`, or null for anything else. */
export function scriptPair(openTag: string, closeTag: string, text: string): string | null {
  const open = SCRIPT_TAG.exec(openTag);
  const close = SCRIPT_TAG.exec(closeTag);
  if (!open || open[1] || /\/\s*>$/.test(openTag) || !close || !close[1]) return null;
  const name = open[2]!.toLowerCase();
  return close[2]!.toLowerCase() === name ? scriptNumber(name, text) : null;
}
