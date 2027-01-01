// oxlint-disable effecttsgo/node-builtin-import -- The build plugin works on real files outside an Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import type { Plugin } from "vite-plus";

import { cacheCompiledMessages } from "../vite/messageCompiler";

const SETTINGS = [
  "pnpm-lock.yaml",
  "apps/web/gt.config.json",
  "apps/web/vite.config.ts",
  "apps/web/vite/messageCompiler.ts",
];
const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-kept-messages-"));
afterEach(() => NodeFS.rmSync(directory, { recursive: true, force: true }));

function checkout(name: string) {
  const root = NodePath.join(directory, name);
  for (const file of SETTINGS) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, file), "first");
  }
  return root;
}

/** Returns what a build makes of `App.tsx`, and whether it had to compile it. */
function build(root: string, code: string) {
  let compiled = false;
  const compiler = {
    name: "compiler",
    transform: {
      handler: (text: string, id: string) => {
        compiled = true;
        return { code: `compiled ${text}`, map: { mappings: "AAAA", sources: [id] } };
      },
    },
  } as unknown as Plugin;
  const [kept, keeper] = cacheCompiledMessages(
    compiler,
    root,
    NodePath.join(directory, "kept"),
  ) as unknown as [
    { transform: { handler: (code: string, id: string) => unknown } },
    { configResolved: (config: unknown) => void; buildEnd: () => void },
  ];
  const id = NodePath.join(root, "apps/web/src/App.tsx");
  keeper.configResolved({ build: { sourcemap: true } });
  const result = kept.transform.handler(code, id);
  keeper.buildEnd();
  expect(result).toEqual({
    code: `compiled ${code}`,
    map: { mappings: "AAAA", sources: [id] },
  });
  return compiled;
}

it("compiles a file again exactly when it or a setting has changed", () => {
  const root = checkout("one");
  expect(build(root, "text")).toBe(true);
  expect(build(root, "text")).toBe(false);
  expect(build(checkout("two"), "text")).toBe(false);
  expect(build(root, "other text")).toBe(true);
  for (const file of SETTINGS) {
    NodeFS.writeFileSync(NodePath.join(root, file), "second");
    expect(build(root, "other text")).toBe(true);
    expect(build(root, "other text")).toBe(false);
  }
  NodeFS.writeFileSync(NodePath.join(directory, "kept/messages.json"), '{"cut off');
  expect(build(root, "other text")).toBe(true);
});
