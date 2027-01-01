import { expect, it } from "vite-plus/test";

import { matchingTests } from "./matching-tests.ts";

const packages = [
  { name: "server", dir: "apps/server" },
  { name: "@t3tools/mobile", dir: "apps/mobile" },
  { name: "@t3tools/web", dir: "apps/web" },
  { name: "@t3tools/shared", dir: "packages/shared" },
  { name: "@t3tools/client-runtime", dir: "packages/client-runtime" },
];

const repository: Record<string, string> = {
  "packages/shared/package.json": JSON.stringify({
    exports: { "./words": "./src/words.ts", "./parts/*": { default: "./src/parts/*.ts" } },
  }),
  "packages/shared/src/words.ts": "",
  "packages/shared/src/parts/one.ts": "",
  "packages/shared/src/unused.ts": "",
  "apps/server/vite.config.ts": 'export default { setupFiles: ["./src/setup.ts"] };',
  "apps/server/src/setup.ts":
    'const names = ["@t3tools/client-runtime", "@t3tools/client-runtime/*"];',
  "apps/server/src/captain.ts": 'import { text } from "./captainText.ts";',
  "apps/server/src/captainText.ts": 'export * from "@t3tools/shared/words";',
  "apps/server/src/other.ts": 'const worker = new URL("./worker.ts", import.meta.url);',
  "apps/server/src/worker.ts": "",
  "apps/server/src/types.ts": "",
  "apps/server/src/asset.raw.html": "",
  "apps/server/src/loose.ts": "",
  "apps/server/src/captain.test.ts": 'import { text } from "./captainText.ts";',
  "apps/server/stories/Captain.story.ts": `
    import type { Kind } from "../src/types.ts";
    import { brief } from "../src/captain.ts";`,
  "apps/server/stories/Other.story.ts": `
    import { other } from "../src/other.ts";
    import one from "@t3tools/shared/parts/one";
    import gone from "@t3tools/mobile/gone";`,
  "apps/mobile/src/Feed.tsx": 'import { row } from "./Row";',
  "apps/mobile/src/Row.native.tsx": "",
  "apps/mobile/src/preview.test.ts": 'vi.mock("./Feed");',
  "apps/mobile/src/style.css": "",
  "apps/mobile/package.json": JSON.stringify({ exports: {} }),
  "apps/web/src/Row.tsx": "",
  "apps/web/src/rows.test.ts": 'import { Row } from "~/Row";',
  "apps/web/src/Screen.browser.test.tsx": 'import { Row } from "./Row";',
  "packages/client-runtime/stories/Sync.story.ts": 'await import("../src/sync.js");',
  "packages/client-runtime/src/sync.ts": "",
  "packages/client-runtime/package.json": JSON.stringify({ exports: {} }),
  "apps/web/package.json": "{}",
};
for (let test = 0; test < 13; test++) {
  repository[`apps/mobile/src/common${test}.test.ts`] = 'import "./common.ts";';
}
repository["apps/mobile/src/common.ts"] = "";

const dependents = (file: string) =>
  file.startsWith("apps/mobile/") ? ["@t3tools/mobile"] : ["server", "@t3tools/client-runtime"];
const picked = (...changed: ReadonlyArray<string>) =>
  matchingTests(
    { files: new Set(Object.keys(repository)), packages, read: (file) => repository[file] ?? "" },
    changed,
    dependents,
  ).map((file) => file.replace(/^.*\//, ""));

const allStories = ["Captain.story.ts", "Other.story.ts", "Sync.story.ts"];

it("runs a story when anything it imports changed, at any distance", () => {
  expect(picked("apps/server/src/captain.ts")).toEqual(["Captain.story.ts"]);
  expect(picked("apps/server/src/captainText.ts")).toEqual(["Captain.story.ts"]);
  expect(picked("packages/shared/src/words.ts")).toEqual(["Captain.story.ts"]);
  expect(picked("packages/shared/src/parts/one.ts")).toEqual(["Other.story.ts"]);
  expect(picked("apps/server/src/worker.ts")).toEqual(["Other.story.ts"]);
  expect(picked("packages/client-runtime/src/sync.ts")).toEqual(["Sync.story.ts"]);
});

it("counts the test config and the manifests a story goes through as part of it", () => {
  expect(picked("apps/server/src/setup.ts")).toEqual(["Captain.story.ts", "Other.story.ts"]);
  expect(picked("packages/shared/package.json")).toEqual(["Captain.story.ts", "Other.story.ts"]);
  expect(picked("apps/mobile/package.json")).toEqual(["Other.story.ts"]);
  // A small screen change may add an export here. No story of the server runs for that.
  expect(picked("packages/client-runtime/package.json")).toEqual(["Sync.story.ts"]);
  expect(picked("apps/web/package.json")).toEqual([]);
});

it("runs all stories a file could belong to when no import names it", () => {
  expect(picked("apps/server/src/loose.ts")).toEqual(["Captain.story.ts", "Other.story.ts"]);
  expect(picked("apps/server/src/asset.raw.html")).toEqual(allStories);
  expect(picked("pnpm-lock.yaml")).toEqual(allStories);
  expect(picked("packages/shared/src/deleted.ts")).toEqual(allStories);
  expect(picked("packages/shared/src/unused.ts")).toEqual([]);
  expect(picked("apps/mobile/src/style.css")).toEqual([]);
});

it("runs the client tests that import a changed file themselves, unless it is a common one", () => {
  expect(picked("apps/web/src/Row.tsx")).toEqual(["rows.test.ts"]);
  expect(picked("apps/mobile/src/Feed.tsx")).toEqual(["preview.test.ts"]);
  expect(picked("apps/mobile/src/Row.native.tsx")).toEqual([]);
  expect(picked("apps/mobile/src/common.ts")).toEqual([]);
});

it("leaves out tests that changed themselves, which run anyway", () => {
  expect(picked("apps/server/stories/Captain.story.ts", "apps/mobile/src/preview.test.ts")).toEqual(
    [],
  );
});
