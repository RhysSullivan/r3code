// Fences enriched-markdown colours itself: cpp/highlight/CodeBlockLanguages.cpp entries with a default grammar.
const NATIVE_HIGHLIGHT_FENCES = new Set([
  "bash",
  "c",
  "css",
  "go",
  "golang",
  "html",
  "java",
  "javascript",
  "js",
  "json",
  "jsx",
  "markdown",
  "md",
  "py",
  "python",
  "rs",
  "rust",
  "sh",
  "shell",
  "ts",
  "tsx",
  "typescript",
  "yaml",
  "yml",
  "zsh",
]);

// Header names from enriched-markdown's CodeBlockLanguages.cpp that are not the fence capitalized.
const FENCE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  cc: "C++",
  cpp: "C++",
  cxx: "C++",
  cs: "C#",
  csharp: "C#",
  graphql: "GraphQL",
  objc: "Objective-C",
  objectivec: "Objective-C",
  php: "PHP",
  rb: "Ruby",
  scss: "SCSS",
  sql: "SQL",
  toml: "TOML",
  xml: "XML",
};

export function codeFenceDisplayName(fence: string): string {
  const name = fence.toLowerCase();
  return Object.hasOwn(FENCE_DISPLAY_NAMES, name)
    ? FENCE_DISPLAY_NAMES[name]!
    : name.charAt(0).toUpperCase() + name.slice(1);
}

/** A fenced code block for `code`, with a backtick fence longer than any backtick run inside it. */
export function fencedCodeMarkdown(code: string, language: string): string {
  let longestRun = 0;
  for (const [run] of code.matchAll(/`+/g)) longestRun = Math.max(longestRun, run.length);
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}${language}\n${code}\n${fence}`;
}

export type CodeFenceRenderer =
  | { readonly kind: "mermaid" }
  | { readonly kind: "math" }
  | { readonly kind: "highlight"; readonly language: string }
  | { readonly kind: "native" };

/**
 * Mermaid and math fences first: highlights knows `mermaid` too, and would claim it as code.
 * `resolveLanguage` names the highlights language of a fence, or `text`.
 */
export function resolveCodeFenceRenderer(
  fence: string,
  mathRenderingEnabled: boolean,
  resolveLanguage: (fence: string) => string,
): CodeFenceRenderer {
  const name = fence.toLowerCase();
  if (name === "mermaid") return { kind: "mermaid" };
  if (fence === "math" && mathRenderingEnabled) return { kind: "math" };
  if (NATIVE_HIGHLIGHT_FENCES.has(name)) return { kind: "native" };
  const language = resolveLanguage(name);
  return language === "text" ? { kind: "native" } : { kind: "highlight", language };
}
