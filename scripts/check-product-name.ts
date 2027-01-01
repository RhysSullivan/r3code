#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- reads the tracked sources and finished builds.
// Finds places that would show upstream's name in this fork, mostly after a sync with upstream.
//
//   node scripts/check-product-name.ts                      our source: what the builds cannot rename
//   node scripts/check-product-name.ts <folder> [<folder>]  also every file of these finished builds
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { codeWithProductName } from "./lib/product-name-build.ts";
import { keptIn, PRODUCT_NAME, STAYS_IN_BUILDS } from "./lib/product-name.ts";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");
const UPSTREAM_NAME = /\bT3(?:<\/?[a-z][^>]*>|&nbsp;|%20|[\s\u00a0])+Code\b/u;
/** Upstream's drawn letters and icons, which no text rule reaches. */
const UPSTREAM_LOGO =
  /M33\.4509 93V47|assetName="T3Mark"|welcome-motion\/(?:light\/)?mark|(?:t3-black|blueprint|nightly)-(?:web|ios|macos|universal|windows)|black-(?:ios|macos|universal)-1024/u;
/** After the rename, since a comparison with our own new name misses what was saved before. */
const SAVED_TEXT = new RegExp(
  `(?:startsWith|endsWith|includes|indexOf|split)\\(\\s*["'\`][^"'\`\\n]*\\b${PRODUCT_NAME}|[!=]==\\s*["'\`][^"'\`\\n]*\\b${PRODUCT_NAME}`,
  "u",
);

/** Reviewed by hand: these recognise earlier names on purpose, or a build never contains them. */
const REVIEWED: ReadonlySet<string> = new Set([
  "apps/server/src/orchestration-v2/hiddenContent.ts",
  "packages/shared/src/productName.ts",
  // Only a development build picks these icons.
  "apps/desktop/src/app/DesktopAssets.ts",
  // The sign-in intro, which `CLOUD_ENABLED` keeps off the screen.
  "apps/mobile-nitro/src/features/connection/WelcomeIntro.tsx",
  // Needs a new signed phone app.
  "apps/mobile/app.config.ts",
]);

const NOT_SHIPPED =
  /\.(?:test|spec|testkit|story|stories|d)\.|\/(?:test|tests|testkit|stories|benchmarks|fixtures|scripts|__mocks__)\/|\.config\.|(?:^|\/)(?:marketing|docs)\//u;

const contextOf = (text: string, index: number) =>
  text.slice(Math.max(0, index - 40), index + 50).replaceAll(/\s+/gu, " ");

/** What a build of this source file would still show, or nothing. */
export function leftInSource(file: string, source: string): string | undefined {
  const kept = keptIn(file);
  if (kept === null || REVIEWED.has(file)) return undefined;
  const renamed = codeWithProductName(file, source, kept, { blankComments: true });
  const saved = SAVED_TEXT.exec(renamed);
  if (saved) return `compares with a saved name: ${contextOf(renamed, saved.index)}`;
  const logo = UPSTREAM_LOGO.exec(renamed);
  if (logo) return `shows upstream's logo: ${contextOf(renamed, logo.index)}`;
  const left = kept.length > 0 ? null : UPSTREAM_NAME.exec(renamed);
  if (left) return `keeps upstream's name: ${contextOf(renamed, left.index)}`;
  const doubled = new RegExp(`${PRODUCT_NAME}(?:<[^>]*>|[\\s{}"'])+Code\\b`, "u").exec(renamed);
  if (doubled) return `splits the name: ${contextOf(renamed, doubled.index)}`;
  return undefined;
}

export function leftInSources(): ReadonlyArray<string> {
  const files = NodeChildProcess.execFileSync(
    "git",
    [
      "grep",
      "-lE",
      "\\bT3|M33\\.4509|blueprint-|nightly-|black-|welcome-motion",
      "--",
      "apps",
      "packages",
    ],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 1 << 26 },
  );
  return files
    .split("\n")
    .filter((file) => /\.(?:[cm]?[jt]sx?|generated\.json)$/u.test(file) && !NOT_SHIPPED.test(file))
    .flatMap((file) => {
      const source = NodeFS.readFileSync(NodePath.join(REPO_ROOT, file), "utf8");
      const left = file.endsWith(".json")
        ? UPSTREAM_LOGO.exec(source) && "was generated with upstream's logo: generate it again"
        : leftInSource(file, source);
      return left == null ? [] : [`${file}: ${left}`];
    });
}

export function leftInBuild(folder: string): ReadonlyArray<string> {
  return NodeFS.globSync("**/*.{js,mjs,cjs,html,json,webmanifest,bundle}", { cwd: folder }).flatMap(
    (file) => {
      const path = NodePath.join(folder, file);
      if (file.includes("node_modules") || !NodeFS.statSync(path).isFile()) return [];
      const text = NodeFS.readFileSync(path, "utf8");
      return Array.from(text.matchAll(new RegExp(UPSTREAM_NAME, "gu")), ({ index }) =>
        text.slice(Math.max(0, index - 40), index + 60).replaceAll(/[`']/gu, '"'),
      )
        .filter((context) => !STAYS_IN_BUILDS.some((phrase) => context.includes(phrase)))
        .map((context) => `${file}: ${context.replaceAll(/\s+/gu, " ")}`);
    },
  );
}

if (import.meta.main) {
  const left = [...leftInSources(), ...process.argv.slice(2).flatMap(leftInBuild)];
  const verdict =
    left.length === 0
      ? `Every text shows ${PRODUCT_NAME}.`
      : `${left.length} places need a decision: see docs/internals/19_product-name.md.`;
  process.stdout.write([...left, verdict, ""].join("\n"));
  process.exitCode = left.length === 0 ? 0 : 1;
}
