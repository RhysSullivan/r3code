import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { requireFrom, rolldownOf, ROOT, storeOf } from "../deps.mjs";

// A new native view can be imported before it has a DOM host. Its factory stays unused
// because registerView selects the host by name, or shows the name of the missing surface.
function nativeViews() {
  const modules = NodePath.join(ROOT, "apps/mobile-nitro/Modules");
  const names = new Set();
  for (const file of NodeFS.globSync("*/src/**/*.nitro.ts", { cwd: modules })) {
    const source = NodeFS.readFileSync(NodePath.join(modules, file), "utf8");
    for (const [, name] of source.matchAll(/export declare class (\w+) extends View\b/g)) {
      if (name !== "ModalScreen" && name !== "T3MarkdownView") names.add(name);
    }
  }
  return [...names].map((name) => `export function ${name}(){}`).join("\n");
}

const INSTALLED_BUILDS = NodePath.join(ROOT, "scripts/personal/nitro/installed-builds.json");
/** The number of the newest build that is on a phone. A checkout without a list of those has none. */
const newestBuild = () =>
  NodeFS.existsSync(INSTALLED_BUILDS)
    ? JSON.parse(NodeFS.readFileSync(INSTALLED_BUILDS, "utf8")).at(-1).build
    : 1;
const PAIRING = {
  mac: "100.64.0.1",
  pairing: "https://install.phone.ts.net:4443/pair",
  environments: [{ id: "studio", label: "studio", url: "https://studio.phone.ts.net" }],
};

/** What an installed build lacks. Its own interface says it, see installed-builds.ts. */
function lackedBy(build) {
  const script = NodePath.join(ROOT, "scripts/personal/nitro/installed-builds.ts");
  return JSON.parse(
    NodeChildProcess.execFileSync(process.execPath, [script, "--lacks", build], {
      encoding: "utf8",
    }),
  );
}

/** Takes that away from the stand-ins for native classes. */
const without = (lacks) =>
  lacks
    .map((name) => {
      const [owner, member] = name.split(".");
      return member
        ? `if (typeof ${owner} === "function") delete ${owner}.prototype[${JSON.stringify(member)}];`
        : `${owner} = undefined;`;
    })
    .join("\n");

export async function buildNitro(deps, installed) {
  const lacks = installed === undefined ? [] : lackedBy(installed);
  const { rolldown } = await rolldownOf(deps);
  const { productNamePlugin } = await import(
    NodePath.join(deps, "scripts/lib/product-name-build.ts")
  );
  const app = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nitro-page-"));
  process.on("exit", () => NodeFS.rmSync(app, { recursive: true, force: true }));
  const here = (file) => NodePath.join(import.meta.dirname, file);
  const mobile = requireFrom(deps, "apps/mobile-nitro");
  const web = requireFrom(deps, "apps/web");
  const aliases = {
    "nitro-ui-renderer": here("renderer.jsx"),
    "nitro-ui-glass": here("renderer.jsx"),
    "nitro-ui-renderer/hybrids": here("renderer.jsx"),
    "nitro-ui-core": here("platform.js"),
    "nitro-ui-runtime": here("platform.js"),
    "nitro-networking": here("platform.js"),
    "phone-list": NodePath.join(
      NodePath.dirname(mobile.resolve("nitro-ui-renderer/package.json")),
      "src/components/List/ListDataSource.ts",
    ),
    "phone-markdown": NodePath.join(storeOf(deps, "marked@"), "marked/lib/marked.esm.js"),
  };
  const names = productNamePlugin();
  const bundle = await rolldown({
    platform: "browser",
    input: here("main.jsx"),
    transform: {
      jsx: "react-jsx",
      target: "esnext",
      define: {
        __DEV__: "false",
        "process.env.NODE_ENV": '"production"',
        "process.env": "{}",
        global: "globalThis",
        PHONE_LACKS: JSON.stringify(lacks),
        PHONE_BUILD: JSON.stringify(installed ?? newestBuild()),
        // As in a build from one's own install page, which knows one's machines.
        __T3CODE_PERSONAL_PAIRING__: JSON.stringify(JSON.stringify(PAIRING)),
      },
    },
    moduleTypes: { ".ttf": "dataurl" },
    plugins: [
      {
        ...names,
        transform(code, id) {
          if (id === here("platform.js")) {
            return [code, nativeViews(), without(lacks)].join("\n");
          }
          return names.transform(code, id.replace(ROOT, deps));
        },
      },
      {
        name: "phone:nitro",
        load: {
          filter: { id: /\.(png|svg|jpg)$/ },
          handler(id) {
            const type = id.endsWith(".svg") ? "svg+xml" : id.endsWith(".jpg") ? "jpeg" : "png";
            return {
              code: `export default {uri:"data:image/${type};base64,${NodeFS.readFileSync(id).toString("base64")}"}`,
              moduleType: "js",
            };
          },
        },
        async resolveId(id, importer) {
          if (aliases[id]) return aliases[id];
          if (/^\.\/(device|preview)Stream\.generated\.ts$/.test(id))
            return here("../native/empty.js");
          if (id.startsWith("app-t3")) return here("platform.js");
          if (importer?.includes("/nitro-ui-navigation/src/") && /\/Navigation\w+\.nitro$/.test(id))
            return here("controllers.js");
          if (/^react(-dom)?($|\/)|^dompurify$/.test(id)) return web.resolve(id);
          if (!importer || /^[./]/.test(id) || importer.includes("/node_modules/")) return;
          const from = importer
            .replace(ROOT, deps)
            .replace(/scripts\/phone\/.*/, "apps/mobile-nitro/package.json");
          const resolved = await this.resolve(id, from, { skipSelf: true });
          if (resolved?.id.startsWith(deps + "/packages/")) return resolved.id.replace(deps, ROOT);
          return resolved;
        },
      },
      {
        name: "phone:english",
        load: { filter: { id: /\/i18n\/translations\/.*\.json$/ }, handler: () => "{}" },
      },
    ],
    onLog(level, log, warn) {
      if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message);
      if (level === "error") warn(level, log);
    },
  });
  const { output } = await bundle.write({ dir: app, format: "esm", entryFileNames: "main.js" });
  await bundle.close();
  const inter = NodePath.dirname(web.resolve("@fontsource-variable/inter/package.json"));
  NodeFS.copyFileSync(
    NodePath.join(inter, "files/inter-latin-wght-normal.woff2"),
    NodePath.join(app, "inter.woff2"),
  );
  const css = NodePath.join(app, "phone.css");
  NodeFS.copyFileSync(here("phone.css"), css);
  return {
    app,
    lacks,
    vendor: app,
    css,
    pages: new Set(
      output.flatMap((c) => c.moduleIds ?? []).map((id) => NodePath.basename(id, ".tsx")),
    ),
    compiled: output.reduce((n, c) => n + (c.moduleIds?.length ?? 0), 0),
  };
}
