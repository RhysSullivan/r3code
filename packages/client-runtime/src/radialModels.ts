import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ModelPreferences } from "@t3tools/contracts/settings";
import { resolveModelFavoriteSlug } from "@t3tools/shared/serverSettings";

/** The caller supplies only options that the ordinary picker can select in this thread. */
export function radialModels<
  T extends { readonly selection: ModelSelection; readonly slug: string },
>(
  options: readonly T[],
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>,
  favorites: ModelPreferences["favorites"],
  defaultModel: ModelSelection | null,
  current: ModelSelection,
): T[] {
  const find = (id: string, model: string) =>
    options.find(
      (o) => o.selection.instanceId === id && (o.slug === model || o.selection.model === model),
    );
  const active = find(current.instanceId, current.model);
  const preferred = defaultModel && find(defaultModel.instanceId, defaultModel.model);
  const ranked = new Set<T>();
  if (preferred) ranked.add(preferred);
  for (const favorite of favorites) {
    const match = find(favorite.provider, resolveModelFavoriteSlug(providers, favorite));
    if (match) ranked.add(match);
  }
  if (active) ranked.add(active);
  // Without stars, put one model from each available provider within reach.
  if (ranked.size < 2) for (const option of options) ranked.add(option);

  const slots: T[] = [];
  for (const option of ranked) {
    if (!slots.some((o) => o.selection.instanceId === option.selection.instanceId))
      slots.push(option);
    if (slots.length === 4) break;
  }
  for (const option of ranked) {
    if (slots.length === 4) break;
    if (!slots.includes(option)) slots.push(option);
  }
  // Keep the provider's direction when a model in its submenu was chosen.
  if (active && !slots.includes(active)) {
    const index = slots.findIndex((o) => o.selection.instanceId === current.instanceId);
    slots[index < 0 ? slots.length - 1 : index] = active;
  }
  return slots;
}
