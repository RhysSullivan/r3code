// oxlint-disable effecttsgo/node-builtin-import -- tests a build step script, not app code.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";

import { selfContained, updateRuntime } from "./update-runtime.ts";

it("runs the framework first and then the screens", () => {
  // The bundler's two files end like this.
  const framework = "(function () { globalThis.framework = 1 })()\n";
  const app = "(function () { globalThis.app = globalThis.framework + 1 })()\n";
  const seen: Record<string, unknown> = {};
  NodeVM.runInNewContext(selfContained({ framework, app }), seen);
  expect(seen).toMatchObject({ framework: 1, app: 2 });
});

it("names the installed versions of the native packages, which the CLI's folders lack", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "runtime-"));
  try {
    const install = (name: string, version: string | undefined) => {
      const source = NodePath.join(root, "store", name);
      const wrapper = NodePath.join(root, ".nitro/native", name);
      NodeFS.mkdirSync(NodePath.join(source, "Sources"), { recursive: true });
      NodeFS.mkdirSync(wrapper, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(source, "package.json"),
        JSON.stringify({ name, version }),
      );
      const link = NodePath.join(wrapper, "Sources");
      if (!NodeFS.existsSync(link)) NodeFS.symlinkSync(NodePath.join(source, "Sources"), link);
    };
    const needed = ["nitro-core", "nitro-ui-renderer", "nitro-ui-runtime"];
    for (const name of needed) install(name, "0.6.1");
    expect(() => updateRuntime(root)).toThrow("nitro-hermes is missing");
    const seen = new Set<string>();
    for (const version of ["0.6.1", "0.6.2", "0.6.1"]) {
      install("nitro-hermes", version);
      seen.add(updateRuntime(root));
    }
    install("nitro-ui-runtime", "0.6.2");
    seen.add(updateRuntime(root));
    expect(seen.size).toBe(3);
    // One with links into two packages stands for both, in whatever order the disk lists them.
    for (const place of ["a", "z"]) {
      const source = NodePath.join(root, "linked", place);
      NodeFS.mkdirSync(NodePath.join(source, "Sources"), { recursive: true });
      NodeFS.symlinkSync(
        NodePath.join(source, "Sources"),
        NodePath.join(root, ".nitro/native/nitro-core", place),
      );
      for (const version of ["1.0.0", "1.0.1"]) {
        const manifest = NodePath.join(source, "package.json");
        NodeFS.writeFileSync(manifest, JSON.stringify({ name: place, version }));
        seen.add(updateRuntime(root));
      }
    }
    expect(seen.size).toBe(7);
    install("nitro-ui-runtime", undefined);
    expect(() => updateRuntime(root)).toThrow("no package with a version");
  } finally {
    NodeFS.rmSync(root, { recursive: true });
  }
});
