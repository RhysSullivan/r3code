/**
 * Builds the page in three parts. The libraries, with the stand-ins for the phone's native parts, are
 * built once per lockfile and shared by every copy of the repository. The app's own code and its styles
 * are built every time, which takes seconds.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { atRepo, compileApp, vendorUrl } from "./compile.mjs";
import { besideOf, CACHE, requireFrom, rolldownOf, ROOT, storeOf, writeWhole } from "./deps.mjs";

const NATIVE = NodePath.join(import.meta.dirname, "native");
const MOBILE = NodePath.join(ROOT, "apps/mobile");
const hashOf = (...parts) => {
  const hash = NodeCrypto.createHash("sha1");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex").slice(0, 16);
};
const text = (file) => NodeFS.readFileSync(file, "utf8");
const json = (file) => {
  try {
    return JSON.parse(text(file));
  } catch {
    return undefined;
  }
};
const themes = () => JSON.parse(text(NodePath.join(MOBILE, "generated-uniwind-theme-names.json")));

const define = {
  __DEV__: "false",
  "process.env.NODE_ENV": '"production"',
  "process.env.EXPO_OS": '"ios"',
  "process.env.EXPO_PUBLIC_SHOWCASE": '"0"',
  "process.env": "{}",
  global: "globalThis",
};
const extensions = (...kinds) => [
  ...kinds.flatMap((kind) => [".tsx", ".ts", ".mjs", ".js"].map((end) => kind + end)),
  ".jsx",
  ".json",
];
const options = {
  platform: "browser",
  shimMissingExports: true,
  transform: { define, jsx: "react-jsx", target: "esnext" },
  onLog(level, log) {
    if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message);
  },
};

function imageModule(file) {
  const bytes = NodeFS.readFileSync(file);
  const png = file.endsWith(".png");
  const uri = `data:image/${png ? "png" : "jpeg"};base64,${bytes.toString("base64")}`;
  const size = png ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : {};
  return `const source = ${JSON.stringify({ uri, ...size })}; export { source as default, source as "module.exports" };`;
}
const images = {
  name: "phone:images",
  load: { filter: { id: /\.(png|jpe?g|gif|webp)$/ }, handler: (id) => imageModule(id) },
};
const noStyles = {
  name: "phone:no-styles",
  load: { filter: { id: /\.css$/ }, handler: () => ({ code: "", moduleType: "js" }) },
};

async function buildApp(rolldown, files, out) {
  const used = new Set();
  const own = {
    name: "phone:app",
    resolveId: {
      filter: { id: /^[@\w]/ },
      handler(specifier, importer) {
        if (importer)
          throw new Error(
            `compile.mjs overlooked the import of ${specifier} in ${NodePath.relative(ROOT, importer)}.`,
          );
      },
    },
    load: {
      filter: { id: /\.([mc]?[jt]sx?|json)$/ },
      handler(id) {
        const file = NodePath.relative(ROOT, id);
        // English only: the other languages would be a third of the page.
        if (/i18n\/translations\/(?!en\.)/.test(file)) return "{}";
        const compiled = files.get(file);
        if (!compiled) return undefined;
        used.add(file);
        return { code: atRepo(compiled.code), moduleType: "js" };
      },
    },
  };
  const bundle = await rolldown.rolldown({
    ...options,
    input: NodePath.join(import.meta.dirname, "page/main.jsx"),
    resolve: { extensions: extensions(".ios", ".native", "") },
    external: /^\/v\//,
    plugins: [own, images, noStyles],
  });
  await bundle.write({ dir: out, format: "esm", entryFileNames: "main.js" });
  await bundle.close();
  const uses = {};
  for (const file of used) {
    for (const [specifier, names] of Object.entries(files.get(file).uses)) {
      uses[specifier] = [...new Set([...(uses[specifier] ?? []), ...names])].sort();
    }
  }
  return uses;
}

/** Another run may have finished the same folder first; then that one stays. */
function putInPlace(temporary, dir) {
  try {
    NodeFS.renameSync(temporary, dir);
  } catch (error) {
    if (!NodeFS.existsSync(dir)) throw error;
    NodeFS.rmSync(temporary, { recursive: true });
  }
}

/** Installed apart from the workspace, by its own lockfile: web/package.json says why. */
function reactNativeWeb() {
  const own = NodePath.join(import.meta.dirname, "web");
  const dir = NodePath.join(CACHE, `web-${hashOf(text(NodePath.join(own, "package-lock.json")))}`);
  if (!NodeFS.existsSync(dir)) {
    const temporary = besideOf(dir);
    NodeFS.cpSync(own, temporary, { recursive: true });
    NodeChildProcess.execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: temporary,
      stdio: "pipe",
    });
    putInPlace(temporary, dir);
  }
  return NodePath.join(dir, "node_modules/react-native-web");
}

const standIns = () =>
  new Map(
    text(NodePath.join(NATIVE, "modules.txt"))
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" "))
      .map(([name, file]) => [name, NodePath.join(NATIVE, file)]),
  );

/** The libraries as modules a browser can load by themselves, one per name the app imports. */
async function buildLibraries(rolldown, deps, uses, out) {
  const folders = [
    "apps/mobile",
    "packages/client-runtime",
    "packages/shared",
    "packages/contracts",
  ];
  const requires = folders.map((dir) => requireFrom(deps, dir));
  const web = reactNativeWeb();
  const uniwindWeb = NodePath.join(
    deps,
    "apps/mobile/node_modules/uniwind/dist/module/components/web",
  );
  const alias = standIns();
  const wrapped = "\0phone:";
  const resolver = {
    name: "phone:libraries",
    resolveId: {
      filter: { id: /^(?![./])|createOrderedCSSStyleSheet|\/useLinking(\.js)?$/ },
      async handler(specifier, importer) {
        if (specifier.startsWith(wrapped)) return specifier;
        // A web app takes its links from the address bar; this is a phone.
        if (specifier.startsWith("./useLinking"))
          return NodePath.join(NodePath.dirname(importer), "useLinking.native.js");
        const standIn = alias.get(specifier);
        if (standIn) return standIn;
        // Uniwind's web components wrap React Native Web and give it the app's class names.
        const inside =
          importer?.includes("/uniwind/dist") ||
          importer === NodePath.join(NATIVE, "react-native.jsx");
        if (specifier === "react-native")
          return inside ? `${web}/dist/index.js` : NodePath.join(NATIVE, "react-native.jsx");
        if (specifier.startsWith("react-native/")) {
          throw new Error(
            `${importer} needs ${specifier}, which only a phone has. Name a stand-in in native/modules.txt.`,
          );
        }
        if (specifier === "react-native-web") return `${web}/dist/index.js`;
        if (specifier.startsWith("react-native-web/"))
          return `${web}/${specifier.slice(17).replace(/(\.js)?$/, ".js")}`;
        if (specifier.startsWith("./create"))
          return importer?.includes("react-native-web/dist")
            ? `${uniwindWeb}/createOrderedCSSStyleSheet.js`
            : undefined;
        if (specifier === "@react-native/assets-registry/registry")
          return `${web}/dist/modules/AssetRegistry/index.js`;
        if (/^react(-dom)?($|\/)/.test(specifier)) return requires[0].resolve(specifier);
        if (importer && !importer.startsWith(NATIVE) && !importer.startsWith(wrapped))
          return undefined;
        for (const dir of folders) {
          const found = await this.resolve(specifier, NodePath.join(deps, dir, "package.json"), {
            skipSelf: true,
          });
          if (found) return found;
        }
        throw new Error(
          `The app imports ${specifier}, which is neither installed nor in native/modules.txt.`,
        );
      },
    },
    load: {
      filter: { id: /^\0phone:/ },
      async handler(id) {
        const specifier = id.slice(wrapped.length, -1);
        const found = await this.resolve(specifier, id, { skipSelf: false });
        const module = JSON.stringify(specifier);
        const pick = (names) =>
          names
            .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== "default")
            .map(
              (name, index) =>
                `const _${index} = all[${JSON.stringify(name)}]; export { _${index} as ${name} };`,
            )
            .join(" ");
        const js = (code) => ({ code, moduleType: "js" });
        if (/^\s*(import|export)\b/m.test(text(found.id))) {
          // A name that a stand-in lacks is undefined, not an error that keeps the whole page from loading.
          const named = alias.has(specifier)
            ? `import * as all from ${module}; ${pick(uses[specifier])}`
            : "";
          return js(`export * from ${module}; export { default } from ${module}; ${named}`);
        }
        // CommonJS has no list of its exports: take what the app names, and what Node finds in it.
        const names = new Set(uses[specifier]);
        if (names.delete("*")) {
          const all = requires.flatMap((req) => {
            try {
              return Object.keys(req(specifier));
            } catch {
              return [];
            }
          });
          for (const name of all) names.add(name);
        }
        return js(
          `import * as all from ${module}; ${pick([...names])} export default all.default;`,
        );
      },
    },
    transform: {
      filter: { id: /uniwind\/dist.*\/config\/config\.js$|@legendapp\/list\/.*web\.mjs$/ },
      handler(code, id) {
        if (id.includes("/uniwind/")) {
          return `${code}\n;Uniwind.__reinit(() => ({}), ${JSON.stringify([...new Set(["light", "dark", ...themes()])])})`;
        }
        // Its web build has no content insets, and the app's lists count on them as on iOS.
        const inset = /(function getContentInsetTop\(ctx\) \{)[^}]*\{\s*return 0;\s*\}\s*\}/;
        return code.replace(inset, "$1 return ctx.state.props.contentInset?.top ?? 0; }");
      },
    },
  };
  const input = Object.fromEntries(
    Object.keys(uses).map((name) => [vendorUrl(name).slice(3, -3), `${wrapped}${name}!`]),
  );
  const bundle = await rolldown.rolldown({
    ...options,
    input,
    resolve: { extensions: extensions(".web", "") },
    plugins: [resolver, images, noStyles],
  });
  await bundle.write({
    dir: out,
    format: "esm",
    entryFileNames: "[name].js",
    chunkFileNames: "shared-[hash].js",
  });
  await bundle.close();
  const inter = NodePath.dirname(
    requireFrom(deps, "apps/web").resolve("@fontsource-variable/inter/package.json"),
  );
  NodeFS.copyFileSync(`${inter}/files/inter-latin-wght-normal.woff2`, `${out}/inter.woff2`);
  const sans = NodePath.dirname(requires[0].resolve("@expo-google-fonts/dm-sans/package.json"));
  for (const name of ["400Regular", "500Medium", "700Bold"])
    NodeFS.copyFileSync(`${sans}/${name}/DMSans_${name}.ttf`, `${out}/${name}.ttf`);
}

async function libraries(rolldown, deps, uses) {
  const nativeFiles = NodeFS.readdirSync(NATIVE)
    .sort()
    .map((name) => text(NodePath.join(NATIVE, name)));
  const key = hashOf(
    text(NodePath.join(deps, "pnpm-lock.yaml")),
    text(NodePath.join(import.meta.dirname, "web/package-lock.json")),
    text(import.meta.filename),
    JSON.stringify(themes()),
    ...nativeFiles,
  );
  const pointer = NodePath.join(CACHE, `libraries-${key}.json`);
  const known = json(pointer);
  const enough = Object.entries(uses).every(
    ([name, wanted]) => known?.uses[name] && wanted.every((one) => known.uses[name].includes(one)),
  );
  if (enough && NodeFS.existsSync(known.dir)) return { dir: known.dir, pointer, built: false };
  const all = { ...known?.uses };
  for (const [name, wanted] of Object.entries(uses))
    all[name] = [...new Set([...(all[name] ?? []), ...wanted])].sort();
  const dir = NodePath.join(CACHE, `libraries-${key}-${hashOf(JSON.stringify(all))}`);
  const temporary = besideOf(dir);
  await buildLibraries(rolldown, deps, all, temporary);
  putInPlace(temporary, dir);
  writeWhole(pointer, JSON.stringify({ dir, uses: all }));
  return { dir, pointer, built: true };
}

const FONTS = `
@font-face { font-family: "System"; font-weight: 100 900; src: url("/v/inter.woff2"); }
@font-face { font-family: "-apple-system"; font-weight: 100 900; src: url("/v/inter.woff2"); }
@font-face { font-family: "ui-monospace"; src: local("DejaVu Sans Mono"), local("Liberation Mono"), local("Menlo"); }
@font-face { font-family: "DMSans-Regular"; src: url("/v/400Regular.ttf"); }
@font-face { font-family: "DMSans-Medium"; src: url("/v/500Medium.ttf"); }
@font-face { font-family: "DMSans-Bold"; src: url("/v/700Bold.ttf"); }
html, body, #root { height: 100%; margin: 0; }
#root { display: flex; }
* { scrollbar-width: none; }
`;

/** Tailwind and Uniwind, as Metro runs them, over the class names in the app's compiled code. */
async function styles(deps, files, work) {
  const vite = storeOf(deps, "@tailwindcss+vite@");
  const [{ compile }, { Scanner }] = await Promise.all(
    ["node/dist/index.mjs", "oxide/index.js"].map((file) => import(`${vite}/@tailwindcss/${file}`)),
  );
  const content = [...files]
    .filter(([file]) => file.startsWith("apps/"))
    .map(([, { code }]) => ({ content: code, extension: "js" }));
  const candidates = new Scanner({}).scanFiles(content).sort();
  const global = text(NodePath.join(MOBILE, "global.css"));
  const generated = text(NodePath.join(MOBILE, "generated-uniwind-themes.css"));
  const key = hashOf(
    text(import.meta.filename),
    text(NodePath.join(deps, "pnpm-lock.yaml")),
    global,
    generated,
    candidates.join("\n"),
  );
  const kept = NodePath.join(CACHE, `styles-${key}.css`);
  if (NodeFS.existsSync(kept)) return kept;
  const uniwind = NodePath.join(deps, "apps/mobile/node_modules/uniwind");
  const shared = NodePath.join(uniwind, "dist/shared");
  const { U: Config } = await import(
    NodePath.join(
      shared,
      NodeFS.readdirSync(shared).find((name) => name.endsWith(".mjs")),
    )
  );
  const tailwind = NodePath.join(
    NodePath.dirname(requireFrom(deps, "apps/mobile").resolve("tailwindcss/package.json")),
    "index.css",
  );
  // Uniwind writes this file into its own package; the package may belong to another copy.
  const entry = NodePath.join(work, "main.css");
  NodeFS.writeFileSync(
    entry,
    global
      .replace('"tailwindcss"', JSON.stringify(tailwind))
      .replace('"uniwind"', '"./uniwind.css"'),
  );
  NodeFS.writeFileSync(NodePath.join(work, "generated-uniwind-themes.css"), generated);
  const config = Config.fromViteConfig({
    cssEntryFile: NodePath.relative(process.cwd(), entry),
    extraThemes: themes(),
    polyfills: { rem: 14 },
    dtsFile: NodePath.join(work, "uniwind.d.ts"),
  });
  await config.generateArtifacts(NodePath.join(work, "uniwind.css"));
  const compiled = await compile(text(entry), { base: work, onDependency() {} });
  const lightning = await import(
    NodeURL.pathToFileURL(
      NodePath.join(NodeFS.realpathSync(uniwind), "../lightningcss/node/index.js"),
    )
  );
  const css = lightning.transform({
    filename: "main.css",
    code: Buffer.from(compiled.build(candidates)),
    visitor: config.cssVisitor,
  });
  writeWhole(kept, css.code.toString() + FONTS);
  return kept;
}

/** The parts in use are marked as used today. What nobody has used for two weeks goes. */
function forgetOld(used) {
  const now = new Date();
  for (const file of used) NodeFS.utimesSync(file, now, now);
  for (const name of NodeFS.readdirSync(CACHE)) {
    const file = NodePath.join(CACHE, name);
    if (now - (NodeFS.statSync(file, { throwIfNoEntry: false })?.mtime ?? now) > 14 * 86_400_000)
      NodeFS.rmSync(file, { recursive: true, force: true });
  }
}

/** Builds what changed and returns where the parts of the page are. */
export async function build(deps) {
  const start = performance.now();
  const took = {};
  const timed = async (name, work) => {
    const from = performance.now();
    const result = await work;
    took[name] = Math.round(performance.now() - from);
    return result;
  };
  const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "phone-page-"));
  process.on("exit", () => NodeFS.rmSync(work, { recursive: true, force: true }));
  const { files, compiled, kept } = await timed("compile", compileApp(deps));
  const rolldown = await rolldownOf(deps);
  const app = NodePath.join(work, "app");
  const [css, vendor] = await Promise.all([
    timed("styles", styles(deps, files, work)),
    timed("app", buildApp(rolldown, files, app)).then((uses) =>
      timed("libraries", libraries(rolldown, deps, uses)),
    ),
  ]);
  forgetOld([css, vendor.dir, vendor.pointer, kept]);
  return {
    app,
    css,
    vendor: vendor.dir,
    took: { ...took, total: Math.round(performance.now() - start) },
    compiled,
    builtLibraries: vendor.built,
  };
}
