// oxlint-disable effecttsgo/node-builtin-import -- a build step script, not app code.
// Which app an over-the-air update fits. The app build and the publisher both ask here.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * Raise this when JavaScript starts to need native behaviour that the generated bridge doesn't show, such as a
 * method that got a new meaning. Installed apps then get no more updates until a new build is on the phone.
 */
const NATIVE_CONTRACT = 1;

const packages = ".nitro/native";

function* sources(folder: string): Generator<string> {
  if (!NodeFS.existsSync(folder)) return;
  for (const entry of NodeFS.readdirSync(folder, { withFileTypes: true })) {
    const path = NodePath.join(folder, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(?:swift|hpp|cpp)$/.test(entry.name)) yield path;
  }
}

/** Reworded comments and moved lines change nothing for JavaScript. */
function code(text: string) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The packages that a folder in `.nitro/native` stands for. The CLI fills that folder with links into the package
 * and leaves its `package.json` out. The versions of Hermes and of the native runtime are among these.
 * The terminal links on into the one of `apps/mobile`, so it stands for two. All are named, because two
 * computers may list the links in different orders.
 */
function packagesBehind(wrapper: string): string[] {
  const found = new Set<string>();
  for (const entry of NodeFS.readdirSync(wrapper, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    let folder = NodePath.dirname(NodeFS.realpathSync(NodePath.join(wrapper, entry.name)));
    while (folder !== NodePath.dirname(folder)) {
      const manifest = NodePath.join(folder, "package.json");
      if (NodeFS.existsSync(manifest)) {
        const { name, version } = JSON.parse(NodeFS.readFileSync(manifest, "utf8")) as {
          name?: string;
          version?: string;
        };
        if (name && version) found.add(`${name}@${version}`);
        break;
      }
      folder = NodePath.dirname(folder);
    }
  }
  if (!found.size) throw new Error(`${wrapper} belongs to no package with a version.`);
  return [...found];
}

/**
 * Names everything that JavaScript can call in the app, from the bridge that Nitro generates out of the specs.
 * Swift behind it may change without a new name: such a fix just waits for the next build.
 * Needs `prepare:native` to have run.
 */
export function updateRuntime(root: string): string {
  const native = NodePath.join(root, packages);
  const lines = NodeFS.readdirSync(native)
    .flatMap((name) => {
      const folder = NodePath.join(native, name);
      const generated = NodePath.join(folder, "nitrogen/generated");
      const bridge = ["apple/swift", "shared/c++"].flatMap((part) => [
        ...sources(NodePath.join(generated, part)),
      ]);
      return [
        ...packagesBehind(folder).map((behind) => `${name} ${behind}`),
        ...bridge.map(
          (path) =>
            `${name}/${NodePath.relative(generated, path)} ${NodeCrypto.createHash("sha256")
              .update(code(NodeFS.readFileSync(path, "utf8")))
              .digest("hex")}`,
        ),
      ];
    })
    .sort();
  // The bytecode and what JavaScript finds at its start come from these, whatever else the CLI may call its folders.
  for (const needed of ["nitro-hermes", "nitro-ui-runtime", "nitro-core", "nitro-ui-renderer"]) {
    if (!lines.some((line) => line.startsWith(`${needed} ${needed}@`))) {
      throw new Error(`The native package ${needed} is missing. Run prepare:native first.`);
    }
  }
  const hash = NodeCrypto.createHash("sha256").update(lines.join("\n")).digest("hex");
  return `r3code-nitro-ios-${NATIVE_CONTRACT}-${hash.slice(0, 16)}`;
}

/** The names under which an asset catalog holds its pictures and fonts. */
export function catalogNames(catalog: string): string[] {
  return NodeFS.readdirSync(catalog)
    .filter((name) => /\.(?:imageset|dataset)$/.test(name))
    .map((name) => name.replace(/\.[a-z]+$/, ""))
    .sort();
}

/** An id for the JavaScript that is built into an app, made from it, so that the publisher finds the same. */
export function builtInId(bytecode: Uint8Array): string {
  const hex = NodeCrypto.createHash("sha256").update(bytecode).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

/**
 * The framework and the screens as one file. Each is a function that calls itself and has no semicolon behind it, so
 * without one here, JavaScript would take the second as an argument for a call of what the first returns.
 */
export function selfContained({ framework, app }: { framework: string; app: string }) {
  return `${framework};\n${app}`;
}
