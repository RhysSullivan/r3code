/**
 * The name this fork shows. Our source keeps saying "T3 Code", as upstream's does, and every build
 * puts this name into the texts of our own modules. See docs/internals/19_product-name.md.
 */
export const PRODUCT_NAME = "R3Code";

/** "T3 …" that names something else: upstream's company, its services, or another product. */
const OTHER_NAMES =
  "Connect|CONNECT|Chat|[Aa]ccount|OS|Pierre|Screens|Tools|[Ff]ork|[Rr]elay|[Tt]eam";

/** Texts that have to stay as they are, by file: something saved earlier is found by them. */
const KEPT: Readonly<Record<string, ReadonlyArray<string> | "all">> = {
  // The Mac keychain entry and Electron's own files go by this name.
  "apps/desktop/src/app/storedAppName.ts": "all",
  // Folders of earlier versions.
  "apps/desktop/src/app/DesktopLegacyLocalStorage.ts": "all",
  "apps/desktop/src/app/DesktopUserData.ts": "all",
  // Marks a `t3` command that the app may replace.
  "apps/desktop/src/app/DesktopCliShim.ts": ["Written by T3 Code:"],
  // The Android folder that holds what was saved before.
  "apps/mobile/src/features/threads/useFileChipShare.ts": ["Movies/T3 Code", "Pictures/T3 Code"],
  "apps/mobile/src/state/mediaActions.ts": ["Movies/T3 Code", "Pictures/T3 Code"],
  // Marks in saved chats, sessions and schedules that nobody sees.
  "apps/server/src/orchestration-v2/Adapters/claudePreparedCompaction.ts": ["T3 Code (background"],
  "apps/server/src/scheduledTasks/checkHandler.ts": ["[This check is handled for"],
  "packages/provider-core/src/server/orchestrationInstructions.ts": ["\\n\\n[T3 Code "],
  "packages/provider-core/src/server/runtimeInstructions.ts": ["`t3_feedback"],
  // The name other companies show or know us by. Codex, for one, offers its models by it.
  "packages/source-control-github/src/shared/definition.ts": ["T3 Code for GitHub"],
  "packages/client-runtime/src/chatGptAccounts.ts": ["Disconnect T3 Code in ChatGPT"],
  "apps/server/src/mcp/McpHttpServer.ts": ['"T3 Code"'],
  "apps/server/src/provider/CodexProvider.ts": ['"T3 Code"'],
  "apps/server/src/provider/CodexChatGptAuth.ts": ['"T3 Code"'],
  "apps/server/src/provider/acp/AntigravityAcpSupport.ts": ['"T3 Code"'],
  "apps/server/src/mcp/McpClientOAuth.ts": ['"T3 Code"'],
  "packages/provider-copilot/src/server/sdk.ts": ['"T3 Code"'],
  "packages/provider-muse/src/server/sdk.ts": ['"T3 Code"'],
};

/** The same in the translation catalogs, by the message's key: "Disconnect T3 Code in ChatGPT's settings too." */
const KEPT_MESSAGES: ReadonlySet<string> = new Set(["804b41d2d3ca3b23"]);

/** Longer texts are programs or whole catalogs, where a bare `T3` can be a variable. */
const LONGEST_PROSE = 20_000;

// Source text spells a line break `\n`, whose `n` would hide the word boundary.
const AFTER_ESCAPE = String.raw`(?<=\\[nrt])`;
const FULL_NAME = new RegExp(
  String.raw`(?:${AFTER_ESCAPE}|\b)(?:([Aa])(\s+))?T3(?:\s|\u00a0|&nbsp;|%20)+Code\b`,
  "gu",
);
const SPLIT_BY_TAG = /\bT3((?:<\/?[a-z][^>]*>)+)\s*Code\b/gu;
const SHORT_NAME = new RegExp(
  String.raw`(?:${AFTER_ESCAPE}|(?<![\w\-./@$<]|Namespace ))(?:([Aa])(\s+))?(?<![\-./@$<]|Namespace )T3(?![\w-]|\.\w|::|\(|\s+(?:${OTHER_NAMES})\b)`,
  "gu",
);

const named = (_match: string, article?: string, space?: string) =>
  article === undefined ? PRODUCT_NAME : `${article}n${space}${PRODUCT_NAME}`;

/** Puts our name into one text. `kept` lists phrases of this file that stay. */
export function withProductName(text: string, kept: ReadonlyArray<string> = []): string {
  if (!text.includes("T3")) return text;
  if (kept.some((phrase) => text.includes(phrase))) return text;
  const full = text
    .replace(FULL_NAME, named)
    .replace(SPLIT_BY_TAG, (_match, tags: string) => `R3${tags}Code`);
  return text.length > LONGEST_PROSE ? full : full.replace(SHORT_NAME, named);
}

/** What stays in a file: phrases, or `null` for a file that no build changes. */
export function keptIn(repoPath: string): ReadonlyArray<string> | null {
  const isOurs = /^(?:apps|packages)\//u.test(repoPath) && !repoPath.includes("node_modules/");
  const kept = KEPT[repoPath] ?? [];
  // A manifest's product name decides file names and where the Mac keeps passwords.
  return !isOurs || kept === "all" || repoPath.endsWith("package.json") ? null : kept;
}

/** Our name in every value of a JSON file, such as a translation catalog. Its keys stay. */
export function jsonWithProductName(source: string, kept: ReadonlyArray<string> = []): string {
  if (!source.includes("T3")) return source;
  const rename = (value: unknown): unknown => {
    if (typeof value === "string") return withProductName(value, kept);
    if (Array.isArray(value)) return value.map(rename);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        KEPT_MESSAGES.has(key) ? entry : rename(entry),
      ]),
    );
  };
  return JSON.stringify(rename(JSON.parse(source)));
}

/** Phrases that a finished build may still contain, with `"` for every kind of quote. */
export const STAYS_IN_BUILDS: ReadonlyArray<string> = [
  ...Object.values(KEPT).flatMap((kept) => (kept === "all" ? [] : kept)),
  ...KEPT_MESSAGES,
  // storedAppName.ts, and the folders of earlier versions.
  "T3 Code ${",
  '"T3 Code (Alpha)"',
  '"T3 Code (Dev)"',
  // The rest of the feedback lines and signatures that KEPT names by their beginning.
  "how you use T3 Code",
  "Only about T3 Code",
  "[T3 Code ",
  // hiddenContent.ts and productName.ts, which recognise both names.
  "T3 Code|R3Code",
  "\\bT3 Code\\b",
];
