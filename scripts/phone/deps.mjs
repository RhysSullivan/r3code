/** Finds installed dependencies, so that a fresh copy of the repository needs no install of its own. */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";

export const ROOT = NodePath.resolve(import.meta.dirname, "../..");
export const CACHE = NodePath.join(
  process.env.XDG_CACHE_HOME ?? NodePath.join(NodeOS.homedir(), ".cache"),
  "t3-phone",
);

/** A name beside `file` for no one but this call. Containers share the cache, and their process ids can be the same. */
export const besideOf = (file) => `${file}.${NodeCrypto.randomUUID()}`;
/** Others see the old file or the whole new one. */
export function writeWhole(file, content) {
  const temporary = besideOf(file);
  NodeFS.writeFileSync(temporary, content);
  NodeFS.renameSync(temporary, file);
}

const lockOf = (root) => {
  try {
    return NodeFS.readFileSync(NodePath.join(root, "pnpm-lock.yaml"), "utf8");
  } catch {
    return undefined;
  }
};
const installed = (root) =>
  ["apps/mobile", "apps/web", "scripts"].every((dir) =>
    NodeFS.existsSync(NodePath.join(root, dir, "node_modules")),
  );
const subfolders = (dir) => {
  try {
    return NodeFS.readdirSync(dir).map((name) => NodePath.join(dir, name));
  } catch {
    return [];
  }
};

/** This copy's own install, or that of a neighbour with the same lockfile, which is only read. */
export function findDeps() {
  if (process.env.PHONE_DEPS) return process.env.PHONE_DEPS;
  if (installed(ROOT)) return ROOT;
  const lock = lockOf(ROOT);
  const parent = NodePath.dirname(ROOT);
  const neighbours = [
    ...subfolders(parent),
    NodePath.resolve(parent, "../..", NodePath.basename(parent)),
  ];
  const found = neighbours.find((dir) => installed(dir) && lockOf(dir) === lock);
  if (found) return found;
  throw new Error(
    "No installed dependencies for this lockfile, here or in a neighbouring copy. Run `vp i` first.",
  );
}

export const requireFrom = (deps, dir) =>
  NodeModule.createRequire(NodePath.join(deps, dir, "package.json"));
export const storeOf = (deps, name) => {
  const store = NodePath.join(deps, "node_modules/.pnpm");
  const found = NodeFS.readdirSync(store).find((dir) => dir.startsWith(name));
  if (!found) throw new Error(`${name} is not in ${store}.`);
  return NodePath.join(store, found, "node_modules");
};
/** The Rolldown that comes with Vite+, as the web app is built with. */
export const rolldownOf = async (deps) =>
  import(
    NodePath.join(
      storeOf(deps, "@voidzero-dev+vite-plus-core@"),
      "@voidzero-dev/vite-plus-core/dist/rolldown/index.mjs",
    )
  );
