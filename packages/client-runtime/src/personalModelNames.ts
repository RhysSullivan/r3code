import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";

const geminiNames = [
  ["gemini-4-hydrogen", "Gemini Hydrogen", "Gemini Flash 4"],
  ["gemini-helium", "Gemini Helium", "Gemini Flash 4.1"],
  ["gemini-4-neon", "Gemini Neon", "Gemini Pro 4"],
  ["gemini-4-carbon", "Gemini Carbon", "Gemini Deep 4"],
  ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", "Gemini Pro 4 · Orchestrator"],
  ["gemini-pro-orchestrator", "Orchestrator (Carbon)", "Gemini Deep 4 · Orchestrator"],
] as const;

const byId = new Map<string, (typeof geminiNames)[number]>(geminiNames.map((row) => [row[0], row]));
export const originalModelNames = new Map<string, string>(
  geminiNames.map(([, original, name]) => [name, original]),
);

function renameModel(model: ServerProviderModel): ServerProviderModel {
  if (model.isCustom) return model;
  // OpenCode and fx qualify the same model ID with a provider prefix.
  const id = model.slug.slice(
    Math.max(model.slug.lastIndexOf("/"), model.slug.lastIndexOf(":")) + 1,
  );
  const match = byId.get(id);
  if (!match) return model;
  const [, original, name] = match;
  // An explicit display-name override on a built-in model is still marked isCustom: false.
  if (
    model.name !== model.slug &&
    model.name !== id &&
    model.name.replace(/^Gemini 4 /, "Gemini ") !== original
  )
    return model;
  const { shortName: _shortName, ...rest } = model;
  return { ...rest, name };
}

function mapCatalog<T>(rename: (item: T) => T) {
  const cache = new WeakMap<readonly T[], readonly T[]>();
  return (items: readonly T[]): readonly T[] => {
    const cached = cache.get(items);
    if (cached) return cached;
    const mapped = items.map(rename);
    const result = mapped.every((item, i) => item === items[i]) ? items : mapped;
    cache.set(items, result);
    return result;
  };
}

export const personalModels = mapCatalog(renameModel);

export const personalProviders = mapCatalog((provider: ServerProvider) => {
  if (!provider.models?.length) return provider;
  const models = personalModels(provider.models);
  return models === provider.models ? provider : { ...provider, models };
});
