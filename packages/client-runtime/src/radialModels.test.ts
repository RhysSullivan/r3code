import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";
import { radialModels } from "./radialModels.ts";

function option(provider: string, slug: string) {
  return { selection: { instanceId: ProviderInstanceId.make(provider), model: slug }, slug };
}
it("reserves the default direction and keeps other providers in place after a submenu pick", () => {
  const a = option("a", "one");
  const b = option("b", "two");
  const c = option("c", "three");
  const d = option("d", "four");
  const second = option("b", "other");
  const options = [second, d, c, a, b];
  const favorites = [b, second, b, c, d, option("locked", "one")].map((o) => ({
    provider: o.selection.instanceId,
    model: o.slug,
  }));
  expect(radialModels(options, [], favorites, a.selection, a.selection)).toEqual([a, b, c, d]);
  expect(radialModels(options, [], favorites, a.selection, second.selection)).toEqual([
    a,
    second,
    c,
    d,
  ]);
  expect(radialModels([b, second], [], favorites, a.selection, b.selection)).toEqual([b, second]);
  expect(radialModels([], [], favorites, a.selection, b.selection)).toEqual([]);
});

it("works on a fresh environment and never mixes up models with identical slugs", () => {
  const a = option("a", "same");
  const b = option("b", "same");
  const c = option("a", "more");
  expect(radialModels([a, c, b], [], [], null, b.selection)).toEqual([b, a, c]);
});
