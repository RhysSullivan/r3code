import { expect, it } from "@effect/vitest";

import appConfig from "../app.json" with { type: "json" };
import personalPairing from "../bundler/personalPairing.ts";
import productName from "../bundler/productName.ts";

it("lists both plugins, which nothing else would miss", () => {
  expect(appConfig.bundler.plugins).toEqual(
    expect.arrayContaining(["./bundler/productName.ts", "./bundler/personalPairing.ts"]),
  );
});

it("puts our name into the texts of this app and of the packages it draws on", () => {
  const { transform } = productName();
  const root = new URL("../../..", import.meta.url).pathname;
  for (const file of ["apps/mobile-nitro/src/a.tsx", "packages/client-runtime/src/a.ts"]) {
    expect(transform('msg`Quit ${{ product: "T3 Code" }}`', `${root}/${file}`)?.code).toBe(
      'msg`Quit ${{ product: "R3Code" }}`',
    );
  }
});

it("builds the machine list in beside what other plugins define", () => {
  const before = process.env.T3CODE_PERSONAL_PAIRING;
  process.env.T3CODE_PERSONAL_PAIRING = '{"mac":"100.64.0.1"}';
  try {
    expect(personalPairing().options({ transform: { define: { other: "1" } } })).toEqual({
      transform: {
        define: { other: "1", __T3CODE_PERSONAL_PAIRING__: JSON.stringify('{"mac":"100.64.0.1"}') },
      },
    });
  } finally {
    if (before === undefined) delete process.env.T3CODE_PERSONAL_PAIRING;
    else process.env.T3CODE_PERSONAL_PAIRING = before;
  }
});
