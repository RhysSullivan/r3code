import type { TopicProjectNesting } from "@t3tools/contracts/topicProject";

export interface TopicProjectGraph {
  /** What each project shows under. `linked` is false where that project shows everything. */
  readonly parents: ReadonlyMap<string, ReadonlyMap<string, { readonly linked: boolean }>>;
  readonly children: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Every project reachable over `edges`, each once, nearest first. Never `slug` itself. */
function reachable(
  edges: (slug: string) => Iterable<string> | undefined,
  slug: string,
): ReadonlyArray<string> {
  const found = new Set<string>([slug]);
  for (const next of found) for (const other of edges(next) ?? []) found.add(other);
  found.delete(slug);
  return [...found];
}

/** Every project under this one, however many ways lead to it. */
export const topicProjectsUnder = (
  { children }: Pick<TopicProjectGraph, "children">,
  slug: string,
) => reachable((next) => children.get(next), slug);

/** Every project this one is under. */
export const topicProjectsOver = ({ parents }: Pick<TopicProjectGraph, "parents">, slug: string) =>
  reachable((next) => parents.get(next)?.keys(), slug);

/**
 * How the listed projects show under each other.
 *
 * Machines decide links apart from each other, so together they can make a loop. The link decided
 * last is then left out, which every client and server works out the same way. A project that is not
 * listed was deleted, or is on a machine that is away: what is under it moves up meanwhile.
 */
export function topicProjectGraph(
  listed: Iterable<string>,
  { links, everything }: TopicProjectNesting,
): TopicProjectGraph {
  const isListed = new Set(listed);
  const known = new Map<string, Set<string>>();
  const over = (slug: string) => reachable((next) => known.get(next), slug);
  const decided = Object.entries(links)
    .flatMap(([slug, parents]) =>
      Object.entries(parents).flatMap(([parent, { key, at }]) =>
        key === null ? [] : [{ slug, parent, at }],
      ),
    )
    .sort(
      (left, right) =>
        left.at - right.at ||
        (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0) ||
        (left.parent < right.parent ? -1 : 1),
    );
  for (const { slug, parent } of decided) {
    if (slug === parent || over(parent).includes(slug)) continue;
    known.set(slug, (known.get(slug) ?? new Set()).add(parent));
  }

  const parents = new Map<string, Map<string, { readonly linked: boolean }>>();
  for (const slug of isListed) {
    const shown = new Map<string, { readonly linked: boolean }>();
    const pending = [...(known.get(slug) ?? [])];
    for (const parent of pending) {
      if (isListed.has(parent)) shown.set(parent, { linked: true });
      else pending.push(...(known.get(parent) ?? []));
    }
    parents.set(slug, shown);
  }

  const roots = [...isListed].filter((slug) => parents.get(slug)!.size === 0);
  for (const all of isListed) {
    if (everything[all]?.on !== true) continue;
    const above = new Set(topicProjectsOver({ parents }, all));
    for (const slug of roots) {
      if (slug === all || everything[slug]?.on === true || above.has(slug)) continue;
      if (links[slug]?.[all]?.hidden === true) continue;
      parents.get(slug)!.set(all, { linked: false });
    }
  }

  const children = new Map<string, Set<string>>();
  for (const [slug, shown] of parents) {
    for (const parent of shown.keys()) {
      children.set(parent, (children.get(parent) ?? new Set()).add(slug));
    }
  }
  return { parents, children };
}
