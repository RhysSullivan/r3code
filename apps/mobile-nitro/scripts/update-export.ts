// oxlint-disable effecttsgo/node-builtin-import -- a build step script, not app code.
// Makes one over-the-air update from this checkout, ready to be signed and published:
//   bun scripts/update-export.ts <new folder> [framework of the installed app] [its runtime]
// It ends with code 3, before the work, if the installed app is made for another runtime.
// The folder gets `assets/<sha256>` and `export.json`. Needs `prepare:native`, and `rsvg-convert` for drawings.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { selfContained, updateRuntime } from "./update-runtime.ts";

interface Bundler {
  splitStaticFramework(
    entry: string,
    options: object,
  ): Promise<{ id: string; framework: string; app: string }>;
}
interface Release {
  compilerFlags: string[];
}
interface Hermes {
  hermescPath: string;
}
interface AppConfig {
  readAppConfig(
    root: string,
  ): Promise<{ entry: string; reactCompiler: boolean; bundler: { plugins: unknown[] } }>;
}
interface Contents {
  images?: Array<{ filename?: string; scale?: string }>;
  data?: Array<{ filename?: string }>;
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const root = NodePath.resolve(import.meta.dirname, "..");
const [target, installedFramework, installedRuntime] = process.argv.slice(2);
if (!target) throw new Error("Name a folder for the update.");
const runtimeVersion = updateRuntime(root);
if (installedRuntime && installedRuntime !== runtimeVersion) {
  console.log(`needs a new app: ${runtimeVersion}`);
  process.exit(3);
}
const folder = NodePath.resolve(target);
const work = NodePath.join(folder, "work");
const catalog = NodePath.join(work, "images.xcassets");
NodeFS.mkdirSync(folder);
NodeFS.mkdirSync(NodePath.join(folder, "assets"));
NodeFS.mkdirSync(work);

// The CLI brings the bundler and the compiler that the app build uses.
const cli = NodeFS.realpathSync(NodePath.join(root, "node_modules/nitro-ui-cli"));
const fromCli = NodeModule.createRequire(NodePath.join(cli, "package.json"));
const load = async <A>(path: string) => (await import(NodeURL.pathToFileURL(path).href)) as A;
const bundlerPath = fromCli.resolve("nitro-ui-bundler/static-framework");
const fromBundler = NodeModule.createRequire(bundlerPath);
const [{ splitStaticFramework }, { compilerFlags }, { hermescPath }, { readAppConfig }] =
  await Promise.all([
    load<Bundler>(bundlerPath),
    load<Release>(fromCli.resolve("nitro-ui-bundler/release")),
    load<Hermes>(fromBundler.resolve("nitro-hermes")),
    load<AppConfig>(NodePath.join(cli, "src/appConfig.ts")),
  ]);

const config = await readAppConfig(root);
const split = await splitStaticFramework(NodePath.resolve(root, config.entry), {
  mode: "production",
  platform: "ios",
  assetCatalog: catalog,
  reactCompiler: config.reactCompiler,
  appPlugins: { root, entries: config.bundler.plugins },
});

function add(key: string, path: string) {
  const data = NodeFS.readFileSync(path);
  const digest = NodeCrypto.createHash("sha256").update(data).digest();
  NodeFS.writeFileSync(NodePath.join(folder, "assets", digest.toString("hex")), data);
  return {
    key,
    file: digest.toString("hex"),
    hash: digest.toString("base64url"),
    size: data.length,
  };
}

async function compile() {
  // An app with another framework gets one along with the screens, in front of them like in the app itself.
  const fits = split.id === installedFramework;
  NodeFS.writeFileSync(NodePath.join(work, "main.js"), fits ? split.app : selfContained(split));
  await execFile(hermescPath, [...compilerFlags, "-emit-binary", "-out", "main.hbc", "main.js"], {
    cwd: work,
    maxBuffer: 1 << 28,
  });
  return {
    framework: fits ? split.id : null,
    launchAsset: add("main.hbc", NodePath.join(work, "main.hbc")),
  };
}

async function asset(entry: string) {
  const place = NodePath.join(catalog, entry);
  const name = entry.replace(/\.[a-z]+$/, "");
  const contents = JSON.parse(
    NodeFS.readFileSync(NodePath.join(place, "Contents.json"), "utf8"),
  ) as Contents;
  const files = [];
  for (const { filename, scale } of (contents.images ?? contents.data ?? []) as Array<{
    filename?: string;
    scale?: string;
  }>) {
    if (!filename) continue;
    const path = NodePath.join(place, filename);
    const extension = NodePath.extname(filename).toLowerCase();
    if (extension === ".svg") {
      // iOS draws an SVG only out of an asset catalog, so an update brings a picture of it.
      const picture = NodePath.join(work, `${name}.png`);
      await execFile("rsvg-convert", ["-z", "8", "-o", picture, path]);
      files.push(add(`${name}@8x.png`, picture));
    } else {
      files.push(add(`${name}${scale ? `@${scale}` : ""}${extension}`, path));
    }
  }
  return files;
}

const [code, assets] = await Promise.all([
  compile(),
  Promise.all(
    NodeFS.readdirSync(catalog)
      .filter((name) => /\.(?:imageset|dataset)$/.test(name))
      .sort()
      .map(asset),
  ),
]);
NodeFS.rmSync(work, { recursive: true });
NodeFS.writeFileSync(
  NodePath.join(folder, "export.json"),
  JSON.stringify({ runtimeVersion, ...code, assets: assets.flat() }),
);
console.log(`${runtimeVersion}, framework ${split.id}, ${code.launchAsset.size} bytes`);
