// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- only spawns the two checkers and passes their exit codes on
// `vp run check [paths]`: format, lint, types and the Effect rules, and beside it the marketing
// site's own check, unless paths are given that it does not depend on.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { decide, readWorkspace } from "../.github/scripts/ci-changes.cjs";

const root = NodePath.join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const paths = args
  .filter((arg) => !arg.startsWith("-"))
  .map((arg) => NodePath.relative(root, NodePath.resolve(arg)).replaceAll("\\", "/"))
  // An owner is looked up by a file inside of its folder.
  .map((file) =>
    NodeFS.statSync(file, { throwIfNoEntry: false })?.isDirectory() ? `${file}/_` : file,
  );
const reachesMarketing =
  // The public copy of this repository comes without that site.
  NodeFS.existsSync(NodePath.join(root, "apps/marketing/tsconfig.json")) &&
  (paths.length === 0 ||
    decide(paths, readWorkspace(), false).affected.includes("@t3tools/marketing"));

const run = (command: string, commandArgs: ReadonlyArray<string>) =>
  new Promise<number>((resolve) => {
    const child = NodeChildProcess.spawn(command, commandArgs, { cwd: root, stdio: "inherit" });
    child.once("error", (error) => {
      console.error(error.message);
      resolve(1);
    });
    child.once("close", (code) => resolve(code ?? 1));
  });

const codes = await Promise.all([
  run(process.execPath, [
    NodePath.join(root, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"),
    "vp",
    "check",
    ...args,
  ]),
  ...(reachesMarketing
    ? [
        run(process.execPath, [
          NodePath.join(root, "node_modules/vite-plus/bin/vp"),
          "run",
          "--filter",
          "@t3tools/marketing",
          "typecheck",
        ]),
      ]
    : []),
]);
process.exitCode = codes.find((code) => code !== 0) ?? 0;
