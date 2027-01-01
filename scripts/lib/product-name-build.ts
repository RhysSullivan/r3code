// oxlint-disable-next-line effecttsgo/node-builtin-import -- build configs load this plugin.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- build configs load this plugin.
import * as NodePath from "node:path";
import { parseSync } from "vite-plus";

import { resolveForkWebIconOverrides } from "./brand-assets.ts";
import { jsonWithProductName, keptIn, withProductName } from "./product-name.ts";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "../..");

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Every text in the program. Patterns stay: they have to go on matching what was saved earlier. */
function collectEdits(node: unknown, code: string, kept: ReadonlyArray<string>, edits: Edit[]) {
  if (Array.isArray(node)) {
    for (const entry of node) collectEdits(entry, code, kept, edits);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const { type, start, end, value } = node as Record<string, unknown>;
  const isText =
    type === "TemplateElement" ||
    type === "JSXText" ||
    (type === "Literal" && typeof value === "string");
  if (isText) {
    const source = code.slice(start as number, end as number);
    const text = withProductName(source, kept);
    if (text !== source) edits.push({ start: start as number, end: end as number, text });
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key !== "range" && typeof child === "object") collectEdits(child, code, kept, edits);
  }
}

export function codeWithProductName(
  fileName: string,
  code: string,
  kept: ReadonlyArray<string> = [],
  { blankComments = false }: { readonly blankComments?: boolean } = {},
): string {
  if (!code.includes("T3")) return code;
  const { program, comments, errors } = parseSync(fileName, code);
  if (errors.length > 0) throw new Error(`${fileName}: ${errors[0]!.message}`);
  const edits: Edit[] = blankComments
    ? comments.map(({ start, end }) => ({ start, end, text: " " }))
    : [];
  collectEdits(program, code, kept, edits);
  let result = "";
  let from = 0;
  for (const edit of edits.toSorted((left, right) => left.start - right.start)) {
    result += code.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  return result + code.slice(from);
}

function transform(code: string, id: string) {
  const [file = "", query = ""] = id.split("?");
  const path = NodePath.relative(REPO_ROOT, file).replaceAll("\\", "/");
  const kept = code.includes("T3") ? keptIn(path) : null;
  if (kept === null) return null;
  const renamed = path.endsWith(".json")
    ? jsonWithProductName(code, kept)
    : /\.[cm]?[jt]sx?$/u.test(path) && query !== "raw"
      ? codeWithProductName(path, code, kept)
      : withProductName(code, kept);
  // Only columns behind a name move, by one character each.
  return renamed === code ? null : { code: renamed, map: null };
}

/** For `vp pack`, where one plugin sees each file as it is on disk. */
export const productNamePlugin = () => ({ name: "t3code:product-name", transform });

/**
 * For Vite. Catalogs are renamed while they are JSON; code after GT hashed each English text,
 * because that hash finds its translation.
 */
export const productNameVitePlugins = () => [
  {
    name: "t3code:product-name-json",
    apply: "build" as const,
    enforce: "pre" as const,
    transform: (code: string, id: string) =>
      id.split("?")[0]!.endsWith(".json") ? transform(code, id) : null,
  },
  {
    name: "t3code:product-name",
    apply: "build" as const,
    enforce: "post" as const,
    transform: (code: string, id: string) =>
      /\.(?:[cm]?[jt]sx?|html|md|txt)$/u.test(id.split("?")[0]!) ? transform(code, id) : null,
    transformIndexHtml: {
      order: "post" as const,
      handler: (html: string) => withProductName(html),
    },
    // Vite copies public files as they are.
    writeBundle(options: { readonly dir?: string | undefined }) {
      const folder = options.dir ?? "";
      const manifest = NodePath.join(folder, "manifest.webmanifest");
      if (!NodeFS.existsSync(manifest)) return;
      NodeFS.writeFileSync(manifest, withProductName(NodeFS.readFileSync(manifest, "utf8")));
      for (const icon of resolveForkWebIconOverrides(folder)) {
        NodeFS.copyFileSync(
          NodePath.join(REPO_ROOT, icon.sourceRelativePath),
          icon.targetRelativePath,
        );
      }
    },
  },
];
