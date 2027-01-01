// oxlint-disable effecttsgo/node-builtin-import -- reads thousands of small files, each when an import first leads to it.
// Tests that a change can break although they are not beside it, picked by what they import.
import * as NodeFS from "node:fs";
import * as NodePathPosix from "node:path/posix";

const CODE = /\.[cm]?[jt]sx?$/;
const TEST = /\.(?:test|spec|story)\.[cm]?[jt]sx?$/;
const STORY = /\.story\.[cm]?[jt]sx?$/;

// The suites that every update round runs on the machine that checks landings, where they stay green.
// apps/server is left out: it runs its files one at a time, and its stories cover it.
// So are the tests in a browser: one takes longer than all other checks of a screen change.
const IMPORTER_SUITES = /^(?:apps\/(?:web|mobile)|packages\/client-runtime)\/(?!.*\.browser\.)/;
// What more tests import is a common part. It says little about any of them, and the round runs them all.
const MOST_IMPORTERS = 12;

const TYPES_ONLY = /^[ \t]*(?:import|export)\s+type\s[^;"']*?from\s*["'][^"'\n]+["']/gm;
const ENDINGS = [
  "",
  ...["", ".native", ".ios", ".android", ".web"].flatMap((kind) => [`${kind}.ts`, `${kind}.tsx`]),
  ".js",
  ".jsx",
  ".mjs",
  ".mts",
  ".cjs",
  ".json",
  "/index.ts",
  "/index.tsx",
];

export interface Workspace {
  /** Every file of the repository, relative to its root. */
  readonly files: ReadonlySet<string>;
  readonly packages: ReadonlyArray<{ readonly name: string; readonly dir: string }>;
  /** "" for a file that is gone. */
  readonly read: (file: string) => string;
}

export const readFrom = (root: string) => {
  const known = new Map<string, string>();
  return (file: string) => {
    let text = known.get(file);
    if (text === undefined) {
      const path = `${root}/${file}`;
      text = NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : "";
      known.set(file, text);
    }
    return text;
  };
};

const targets = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(targets)
      : [];

/** What each file imports, read when it is first asked for. */
function importGraph({ files, packages, read }: Workspace) {
  const exported = new Map<string, { dir: string; exports: Record<string, unknown> }>();
  for (const { name, dir } of packages) {
    const manifest = read(`${dir}/package.json`);
    const entries = manifest === "" ? undefined : JSON.parse(manifest).exports;
    if (entries === undefined) continue;
    exported.set(name, { dir, exports: typeof entries === "string" ? { ".": entries } : entries });
  }
  // Any quoted path counts, so workers and files that are read by their path are found too.
  const names = [...exported.keys()].join("|");
  const specifier = new RegExp(`["'\`]((?:\\.\\.?|~|${names})(?:/[^"'\`\\n$]*)?)["'\`]`, "g");

  const existing = (path: string) => {
    const wanted = NodePathPosix.normalize(path);
    const found = ENDINGS.map((ending) => wanted + ending).filter((file) => files.has(file));
    if (found.length > 0) return found;
    // TypeScript lets an import name the file that would be built from it.
    return [wanted.replace(/\.([cm]?)js(x?)$/, ".$1ts$2")].filter((file) => files.has(file));
  };
  const resolve = (from: string, quoted: string): ReadonlyArray<string> => {
    const wanted = quoted.replace(/\?.*$/, "");
    if (wanted.startsWith("."))
      return existing(NodePathPosix.join(NodePathPosix.dirname(from), wanted));
    if (wanted.startsWith("~")) return existing(`apps/web/src${wanted.slice(1)}`);
    const name = wanted.split("/", wanted.startsWith("@") ? 2 : 1).join("/");
    const owner = exported.get(name);
    if (!owner) return [];
    const entry = `.${wanted.slice(name.length)}`;
    const direct = targets(owner.exports[entry]);
    const matched = Object.entries(owner.exports).flatMap(([pattern, value]) => {
      const [before = "", after] = pattern.split("*");
      if (after === undefined || !entry.startsWith(before) || !entry.endsWith(after)) return [];
      const middle = entry.slice(before.length, entry.length - after.length);
      return targets(value).map((target) => target.replaceAll("*", middle));
    });
    const found = (direct.length > 0 ? direct : matched).flatMap((target) =>
      existing(NodePathPosix.join(owner.dir, target)),
    );
    // The manifest says which file that is, also when it has just lost it. A bare name or a pattern
    // that leads nowhere is not an import but a list of names, such as a lint rule's.
    const listed = found.length === 0 && (entry === "." || entry.includes("*"));
    return listed ? [] : [`${owner.dir}/package.json`, ...found];
  };

  const known = new Map<string, ReadonlySet<string>>();
  const imports = (file: string) => {
    const before = known.get(file);
    if (before) return before;
    const found = new Set<string>();
    known.set(file, found);
    if (!CODE.test(file)) return found;
    // Types are gone when a test runs. The type check covers them.
    for (const [, quoted = ""] of read(file).replace(TYPES_ONLY, "").matchAll(specifier)) {
      for (const target of resolve(file, quoted)) found.add(target);
    }
    return found;
  };
  const reach = (from: ReadonlyArray<string>) => {
    const reached = new Set(from);
    // A set also visits what is added to it on the way.
    for (const file of reached) for (const target of imports(file)) reached.add(target);
    return reached;
  };
  return { imports, reach };
}

/**
 * - Stories, which drive a whole server, client or relay: each that imports a changed file at any
 *   distance. Where the imports cannot tell, all that the file could belong to.
 * - Other tests of the clients: those that import a changed file themselves.
 *
 * `dependents` names the packages that a file belongs to or that depend on it.
 */
export function matchingTests(
  workspace: Workspace,
  changed: ReadonlyArray<string>,
  dependents: (file: string) => ReadonlyArray<string>,
): ReadonlyArray<string> {
  const { files, packages } = workspace;
  const graph = importGraph(workspace);
  const owner = (file: string) => packages.find(({ dir }) => file.startsWith(`${dir}/`));
  const sources = changed.filter((file) => !TEST.test(file));
  const tests = [...files].filter((file) => TEST.test(file));
  const matching = new Set<string>();

  const stories = tests
    .filter((file) => STORY.test(file))
    .map((story) => {
      const home = owner(story);
      // A story also runs what the test config of its package names: set-up files and plugins.
      const around = [`${home?.dir}/vite.config.ts`, `${home?.dir}/package.json`];
      return { story, home: home?.name, reached: graph.reach([story, ...around]) };
    });
  for (const source of sources) {
    const importers = stories.filter(({ reached }) => reached.has(source));
    if (importers.length > 0) {
      for (const { story } of importers) matching.add(story);
      continue;
    }
    // A worker, an asset or a config: something reads it by a path that no import names. Where that
    // can only be its own package, the others are told by their imports.
    const home = owner(source);
    const known =
      files.has(source) && (CODE.test(source) || source === `${home?.dir}/package.json`);
    const possible = known && home ? [home.name] : dependents(source);
    for (const each of stories) {
      if (each.home !== undefined && possible.includes(each.home)) matching.add(each.story);
    }
  }

  const code = new Set(sources.filter((file) => CODE.test(file)));
  const importers = new Map<string, Array<string>>();
  for (const test of code.size > 0 ? tests : []) {
    if (!IMPORTER_SUITES.test(test) || STORY.test(test)) continue;
    for (const file of graph.imports(test)) {
      if (code.has(file)) importers.set(file, [...(importers.get(file) ?? []), test]);
    }
  }
  for (const found of importers.values()) {
    if (found.length <= MOST_IMPORTERS) for (const test of found) matching.add(test);
  }
  return [...matching].sort();
}
