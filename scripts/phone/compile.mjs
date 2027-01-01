/**
 * Turns the app's own files into JavaScript as Metro does: GT's messages, React Compiler, worklets.
 * Results are kept by Git's id of a file's content, so another copy of the repository reads no file twice.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import * as NodeWorkerThreads from "node:worker_threads";
import { CACHE, requireFrom, ROOT, writeWhole } from "./deps.mjs";

const FOLDERS = [
  "apps/mobile/index.ts",
  "apps/mobile/src",
  "scripts/phone/page",
  "packages/client-runtime/src",
  "packages/contracts/src",
  "packages/shared/src",
];
const SKIPPED = /\.(test|bench)\.|\.d\.ts$|\/testing\/|\.generated\/|\.worker\.mts$/;
const PLACE = "/@repo/";
export const vendorUrl = (specifier) => `/v/${specifier.replace(/[^\w.-]/g, "_")}.js`;

const exportsOf = new Map();
/** The file of one of our packages. Everything else that is not a path comes from the shared libraries. */
function ownFile(specifier) {
  const [, name, rest] =
    /^@t3tools\/(client-runtime|contracts|shared)(\/.*)?$/.exec(specifier) ?? [];
  if (specifier.startsWith("@app/")) return `${PLACE}apps/mobile/${specifier.slice(5)}`;
  if (!name) return undefined;
  if (!exportsOf.has(name))
    exportsOf.set(
      name,
      JSON.parse(NodeFS.readFileSync(NodePath.join(ROOT, "packages", name, "package.json"), "utf8"))
        .exports,
    );
  let target = exportsOf.get(name)[`.${rest ?? ""}`];
  while (target && typeof target !== "string") target = target.import ?? target.default;
  return target && `${PLACE}${NodePath.posix.join("packages", name, target)}`;
}

const IMPORT =
  /(?<=^|[;}])((?:import|export)\b[\w$*\s{},]*?\bfrom\s*|import\s*)(["'])([^"'\n]+)\2(\s*with\s*\{[^}]*\})?/gm;
const CALL = /\b(require|import)\((["'])([^"'.\n][^"'\n]*)\2\)/g;

async function compiler(deps) {
  const mobile = requireFrom(deps, "apps/mobile");
  const { transformSync } = await import(
    NodeURL.pathToFileURL(requireFrom(deps, "apps/web").resolve("oxc-transform-react"))
  );
  const kept = {};
  const babel = () => (kept.babel ??= mobile("@babel/core"));
  const plain = { babelrc: false, configFile: false, sourceMaps: false };
  /** This copy's configuration, also where the packages it needs are borrowed from another copy. */
  const config = () => {
    if (kept.config) return kept.config;
    const file = NodePath.join(ROOT, "apps/mobile/babel.config.js");
    const module = { exports: {} };
    const own = NodeModule.createRequire(file);
    const wrapped = NodeVM.runInThisContext(
      NodeModule.Module.wrap(read("apps/mobile/babel.config.js")),
    );
    wrapped(module.exports, (name) => (name.startsWith(".") ? own : mobile)(name), module);
    return (kept.config = module.exports({ cache() {} }));
  };
  /** Metro's own way. Slow, but only it puts worklets and React Compiler together as on the phone. */
  const likeMetro = (code, file) => {
    const { plugins, presets } = config();
    kept.presets ??= presets.map(([name, options]) => [
      mobile.resolve(name),
      { ...options, enableBabelRuntime: false },
    ]);
    const caller = {
      name: "metro",
      bundler: "metro",
      platform: "ios",
      isDev: false,
      isServer: false,
      isNodeModule: false,
      supportsStaticESM: true,
      supportsReactCompiler: true,
    };
    const filename = NodePath.join(ROOT, file);
    return babel().transformSync(code, {
      ...plain,
      cwd: NodePath.join(deps, "apps/mobile"),
      filename,
      plugins,
      presets: kept.presets,
      caller,
    }).code;
  };
  /** Our own three steps of that configuration, without the preset. */
  const withOwnPlugins = (code, file) => {
    const parserOpts = { plugins: ["typescript", ...(file.endsWith("x") ? ["jsx"] : [])] };
    const filename = NodePath.join(ROOT, file);
    return babel().transformSync(code, {
      ...plain,
      filename,
      parserOpts,
      plugins: config().plugins,
    }).code;
  };
  const quickly = (code, file) => {
    const app = file.startsWith("apps/");
    // React Compiler skips a component that holds a tagged template with a value in it, and the
    // app calls itself R3Code, though its source says T3 Code.
    const tagged = app && /`[^`]*\$\{/.test(code) && code.includes("gt-react-native");
    const source = tagged || code.includes("T3") ? withOwnPlugins(code, file) : code;
    // The app counts on React Compiler: without it some effects write options in every render, forever.
    const reactCompiler = app && { target: "19", panicThreshold: "none" };
    const result = transformSync(file, source, {
      jsx: { runtime: "automatic" },
      target: "esnext",
      reactCompiler,
    });
    if (!result.code && result.errors.length)
      throw new Error(`${file}: ${result.errors[0].message}`);
    return result.code;
  };
  return (file, source) => {
    const animated =
      file.startsWith("apps/") &&
      /react-native-reanimated|react-native-worklets|["']worklet["']/.test(source);
    let code = animated ? likeMetro(source, file) : quickly(source, file);
    const uses = {};
    const target = (specifier) => ownFile(specifier) ?? vendorUrl(specifier);
    const use = (specifier, names) => {
      if (!ownFile(specifier))
        uses[specifier] = [...new Set([...(uses[specifier] ?? []), ...names])];
    };
    const hoisted = [];
    code = code.replace(IMPORT, (all, head, quote, specifier) => {
      if (specifier.startsWith(".") || specifier.startsWith("/")) return all;
      const named = /\{([^}]*)\}/.exec(head)?.[1] ?? "";
      const names = named
        .split(",")
        .map((name) => name.trim().split(/\s+as\s+/)[0])
        .filter(Boolean);
      if (head.includes("*")) names.push("*");
      if (/^import\s+[\w$]/.test(head)) names.push("default");
      use(specifier, names);
      // JSON of a library is served as a module like the rest.
      return `${head}${quote}${target(specifier)}${quote}`;
    });
    code = code.replace(CALL, (_all, kind, quote, specifier) => {
      use(specifier, ["*"]);
      if (kind === "import") return `import(${quote}${target(specifier)}${quote})`;
      hoisted.push(
        `import * as $required${hoisted.length} from ${JSON.stringify(target(specifier))};`,
      );
      return `$required${hoisted.length - 1}`;
    });
    return { code: hoisted.join("\n") + code, uses };
  };
}

const git = (...args) =>
  NodeChildProcess.execFileSync("git", ["-C", ROOT, ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
const read = (file) => NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8");

/** Every file of the app with an id of its content: Git's own, unless it was changed since. */
function sources() {
  const files = new Map();
  for (const line of git("ls-files", "-s", "--", ...FOLDERS).split("\n")) {
    const [meta, file] = line.split("\t");
    if (file) files.set(file, meta.split(" ")[1]);
  }
  for (const file of git(
    "ls-files",
    "-m",
    "-o",
    "-d",
    "--exclude-standard",
    "--",
    ...FOLDERS,
  ).split("\n")) {
    if (!file) continue;
    files.delete(file);
    if (NodeFS.existsSync(NodePath.join(ROOT, file)))
      files.set(file, NodeCrypto.createHash("sha1").update(read(file)).digest("hex"));
  }
  return [...files].filter(([file]) => /\.[mc]?[jt]sx?$/.test(file) && !SKIPPED.test(file));
}

const TOOLS = [
  ["apps/web", "oxc-transform-react"],
  ["apps/mobile", "@babel/core"],
  ["apps/mobile", "@generaltranslation/compiler"],
  ["apps/mobile", "babel-preset-expo"],
  ["apps/mobile", "react-native-worklets"],
];
const versionOf = (require, name) => {
  const dir = require.resolve
    .paths(name)
    .map((folder) => NodePath.join(folder, name))
    .find((folder) => NodeFS.existsSync(folder));
  return `${name}@${JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "package.json"), "utf8")).version} `;
};

/** Returns what the bundler asks for, by path in the repository. */
export async function compileApp(deps) {
  const hash = NodeCrypto.createHash("sha1").update(NodeFS.readFileSync(import.meta.filename));
  for (const [dir, tool] of TOOLS) hash.update(versionOf(requireFrom(deps, dir), tool));
  for (const name of ["client-runtime", "contracts", "shared"])
    hash.update(read(`packages/${name}/package.json`));
  for (const file of [
    "apps/mobile/babel.config.js",
    "scripts/lib/product-name-babel.cjs",
    "scripts/lib/product-name.ts",
  ])
    hash.update(read(file));
  const kept = NodePath.join(CACHE, `code-${hash.digest("hex").slice(0, 16)}.json`);
  let known = {};
  try {
    known = JSON.parse(NodeFS.readFileSync(kept, "utf8"));
  } catch {}
  const files = sources();
  // The file's name decides a little too: whether it holds JSX, and which steps it gets.
  const keyOf = ([file, id]) =>
    `${id}${file.startsWith("apps/") ? "a" : "p"}${file.endsWith("x") ? "x" : ""}`;
  const todo = files
    .filter((entry) => !known[keyOf(entry)])
    .map((entry) => ({ file: entry[0], key: keyOf(entry) }));
  if (todo.length > 0) {
    const fresh = todo.length < 30 ? await compileSome(todo, deps) : await compileMany(todo, deps);
    known = { ...known, ...fresh };
    // Old contents go once the store has grown to several times what one copy needs.
    if (Object.keys(known).length > files.length * 4)
      known = Object.fromEntries(files.map((entry) => [keyOf(entry), known[keyOf(entry)]]));
    NodeFS.mkdirSync(CACHE, { recursive: true });
    // A failure is tried again next time: it can have come from the machine, not from the file.
    writeWhole(
      kept,
      JSON.stringify(Object.fromEntries(Object.entries(known).filter(([, { failed }]) => !failed))),
    );
  }
  return {
    compiled: todo.length,
    kept,
    files: new Map(files.map((entry) => [entry[0], known[keyOf(entry)]])),
  };
}

async function compileSome(todo, deps) {
  const compile = await compiler(deps);
  return Object.fromEntries(todo.map(({ file, key }) => [key, compile(file, read(file))]));
}

async function compileMany(todo, deps) {
  const next = new Int32Array(new SharedArrayBuffer(4));
  const parts = Array.from(
    { length: Math.min(8, NodeOS.availableParallelism()) },
    () =>
      new Promise((resolve, reject) => {
        const worker = new NodeWorkerThreads.Worker(import.meta.filename, {
          workerData: { todo, next, deps },
        });
        worker.on("message", resolve).on("error", reject);
      }),
  );
  return Object.assign({}, ...(await Promise.all(parts)));
}

if (!NodeWorkerThreads.isMainThread && NodeWorkerThreads.workerData?.todo) {
  const { todo, next, deps } = NodeWorkerThreads.workerData;
  const compile = await compiler(deps);
  const done = {};
  for (let index = Atomics.add(next, 0, 1); index < todo.length; index = Atomics.add(next, 0, 1)) {
    const { file, key } = todo[index];
    try {
      done[key] = compile(file, read(file));
    } catch (error) {
      // A file the app never loads may not compile; one it loads says so where it is used.
      const code = `throw new Error(${JSON.stringify(String(error.message))})`;
      done[key] = { code, uses: {}, failed: true };
    }
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker of Node, not a window
  NodeWorkerThreads.parentPort.postMessage(done);
}

export const atRepo = (code) => code.replaceAll(PLACE, `${ROOT}/`);
