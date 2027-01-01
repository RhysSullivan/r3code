// This fork's builds put its own name into texts but leave patterns alone (scripts/lib/product-name.ts).
// So here the text is the name of this build, and the pattern is the name in what was saved before.
const NAME = "T3 Code";
const EARLIER_NAME = /\bT3 Code\b/gu;

/** Text from an earlier version or an older machine, with the name this build shows. */
export const withCurrentProductName = (text: string): string => text.replace(EARLIER_NAME, NAME);
