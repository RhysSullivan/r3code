// oxlint-disable effecttsgo/node-builtin-import -- Build plugins run before an Effect runtime exists.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { Plugin } from "vite-plus";

interface Compiled {
  readonly code: string;
  readonly map?: { sources: string[] } | null;
}
type Kept = Record<string, { readonly key: string; readonly compiled: Compiled | null }>;

const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

/** Everything besides the file itself that the compiler's output can depend on. */
function hashSettings(root: string, sourcemap: unknown): string {
  // The lockfile names the compiler, its patches and the GT runtime that it adapts to.
  const files = [
    "pnpm-lock.yaml",
    "apps/web/gt.config.json",
    "apps/web/vite.config.ts",
    "apps/web/vite/messageCompiler.ts",
  ].map((file) => NodeFS.readFileSync(NodePath.join(root, file), "utf8"));
  const environment = Object.entries(process.env)
    .filter(([name]) => /^(NODE_ENV$|_?GT_)/.test(name))
    .sort();
  return digest(JSON.stringify([files, environment, process.version, sourcemap]));
}

/**
 * GT's compiler parses each file with Babel on one thread, which is two thirds of a build. With a
 * `directory`, what it made of a file is used again while the file and every setting are the same.
 * Paths are kept relative, so that a checkout in another folder can use it too.
 */
export function cacheCompiledMessages(
  plugin: Plugin | Plugin[],
  root: string,
  directory: string | undefined,
): Plugin | Plugin[] {
  // As several plugins, it splits translations and learns from one file what to do with another.
  if (!directory || Array.isArray(plugin) || typeof plugin.transform !== "object") return plugin;
  const { transform } = plugin;
  const { handler } = transform;
  const file = NodePath.join(directory, "messages.json");
  let before: Kept = {};
  let settings = "";
  const now: Kept = {};
  return [
    {
      ...plugin,
      transform: {
        ...transform,
        handler(code, id, options) {
          const name = NodePath.relative(root, id);
          if (/node_modules|\0/.test(id) || name.startsWith("..") || NodePath.isAbsolute(name)) {
            return handler.call(this, code, id, options);
          }
          const key = digest(JSON.stringify([settings, name, code]));
          const kept = before[name];
          if (kept?.key === key) {
            now[name] = kept;
            const { compiled } = kept;
            return (
              compiled?.map ? { ...compiled, map: { ...compiled.map, sources: [id] } } : compiled
            ) as ReturnType<typeof handler>;
          }
          const result = handler.call(this, code, id, options);
          const compiled = result as Compiled | null | undefined;
          const sources = compiled?.map?.sources;
          if (
            !(result instanceof Promise) &&
            (!sources || (sources.length === 1 && sources[0] === id))
          ) {
            now[name] = {
              key,
              compiled: compiled ? { code: compiled.code, map: compiled.map ?? null } : null,
            };
          }
          return result;
        },
      },
    },
    {
      name: "t3code:kept-messages",
      configResolved(config) {
        settings = hashSettings(root, config.build.sourcemap);
        try {
          before = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Kept;
        } catch {
          // The first build, or a file that a power failure cut off.
        }
      },
      buildEnd(error) {
        if (error) return;
        NodeFS.mkdirSync(directory, { recursive: true });
        // Not the process ID: containers that share this folder count their own.
        const temporary = `${file}.${NodeCrypto.randomUUID()}`;
        NodeFS.writeFileSync(temporary, JSON.stringify(now));
        NodeFS.renameSync(temporary, file);
      },
    },
  ];
}
