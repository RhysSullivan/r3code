import { expect, it } from "vite-plus/test";

import { leftInSource } from "./check-product-name.ts";
import { codeWithProductName } from "./lib/product-name-build.ts";
import { keptIn, withProductName } from "./lib/product-name.ts";

it.each([
  ["Run a T3 Code server\\nT3 tools load late.", "Run an R3Code server\\nR3Code tools load late."],
  ["Open T3's browser in T3.", "Open R3Code's browser in R3Code."],
  // Upstream's company and services, API names, headers and paths.
  ["Send it to the T3 team over T3 Connect", undefined],
  ["T3.workflow, T3-Captured-At, @T3, /T3", undefined],
])("renames %j", (text, renamed) => {
  expect(withProductName(text)).toBe(renamed ?? text);
});

it("changes texts, never patterns or names of variables", () => {
  expect(
    codeWithProductName("a.tsx", "const T3 = /T3 Code/; <b a={`T3 ${T3}`}>T3\n Code</b>"),
  ).toBe("const T3 = /T3 Code/; <b a={`R3Code ${T3}`}>R3Code</b>");
});

it("keeps the names that something saved earlier or another company knows us by", () => {
  const rename = (file: string, code: string) =>
    codeWithProductName(file, code, keptIn(file) ?? []);
  const codex = 'const CODEX_CLIENT_NAME = "T3 Code"; const hint = "Sign in to T3 Code";';
  expect(rename("apps/server/src/provider/CodexProvider.ts", codex)).toBe(
    'const CODEX_CLIENT_NAME = "T3 Code"; const hint = "Sign in to R3Code";',
  );
  // The Mac finds the key to saved sign-ins by this name.
  expect(keptIn("apps/desktop/src/app/storedAppName.ts")).toBeNull();
  expect(keptIn("apps/desktop/package.json")).toBeNull();
});

it("reports what a build could not rename", () => {
  const file = "apps/web/src/new.tsx";
  expect(leftInSource(file, 'if (text.startsWith("[T3 Code: ")) {}')).toMatch(/saved name/);
  expect(leftInSource(file, "<p><T3Wordmark /><b>T3</b> Code</p>")).toMatch(/splits the name/);
  expect(leftInSource(file, "const isNote = /T3 Code/;")).toMatch(/keeps upstream's name/);
  expect(leftInSource(file, "// T3 Code\nconst a = 'T3 Code';")).toBeUndefined();
});
