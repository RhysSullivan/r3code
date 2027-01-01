import {
  mergeTopicProjectNestings,
  type TopicProjectLink,
  type TopicProjectNesting,
  type TopicProjectOrder,
} from "@t3tools/contracts/topicProject";
import {
  type TopicProjectGraph,
  topicProjectGraph,
  topicProjectsUnder,
} from "@t3tools/shared/topicProjectGraph";

import { planTopicProjectPlaces, sortTopicProjects, type TopicProject } from "./topicProjects.ts";

export interface TopicProjectArrangement {
  /** All of them, as `mergeTopicProjects` lists them. */
  readonly projects: ReadonlyArray<TopicProject>;
  readonly order: TopicProjectOrder;
  readonly nesting: TopicProjectNesting;
}

/** The places that count among the projects under `parent`: each link's own, or else the general one. */
const placesUnder = (
  parent: string | null,
  { order, nesting }: Pick<TopicProjectArrangement, "order" | "nesting">,
): TopicProjectOrder =>
  parent === null
    ? order
    : {
        ...order,
        ...Object.fromEntries(
          Object.entries(nesting.links).flatMap(([slug, parents]) => {
            const link = parents[parent];
            return link === undefined || link.key === null
              ? []
              : [[slug, { key: link.key, at: link.at }]];
          }),
        ),
      };

function projectsUnder(
  parent: string | null,
  graph: TopicProjectGraph,
  arrangement: TopicProjectArrangement,
): ReadonlyArray<TopicProject> {
  const { projects } = arrangement;
  const shown =
    parent === null
      ? projects.filter(({ slug }) => graph.parents.get(slug)?.size === 0)
      : projects.filter(({ slug }) => graph.children.get(parent)?.has(slug) === true);
  return parent === null ? shown : sortTopicProjects(shown, placesUnder(parent, arrangement));
}

export interface TopicProjectRow {
  /** A project has one row under each project it shows under, so its slug does not name a row. */
  readonly key: string;
  readonly project: TopicProject;
  /** The project this row is under. */
  readonly parent: TopicProject | null;
  readonly depth: number;
  /** How many it has right under it, folded or not. */
  readonly childCount: number;
  readonly folded: boolean;
}

/** The projects as the list draws them, those under another right below it. */
export function topicProjectRows(
  arrangement: TopicProjectArrangement,
  /** Slugs of projects whose own are not shown. */
  folded: ReadonlySet<string> = new Set(),
): ReadonlyArray<TopicProjectRow> {
  const graph = topicProjectGraph(
    arrangement.projects.map(({ slug }) => slug),
    arrangement.nesting,
  );
  const rows: TopicProjectRow[] = [];
  const add = (parent: TopicProjectRow | null) => {
    for (const project of projectsUnder(parent?.project.slug ?? null, graph, arrangement)) {
      const childCount = graph.children.get(project.slug)?.size ?? 0;
      const row: TopicProjectRow = {
        key: parent === null ? project.slug : `${parent.key}/${project.slug}`,
        project,
        parent: parent?.project ?? null,
        depth: parent === null ? 0 : parent.depth + 1,
        childCount,
        folded: childCount > 0 && folded.has(project.slug),
      };
      rows.push(row);
      if (!row.folded) add(row);
    }
  };
  add(null);
  return rows;
}

/** A project and every one under it, each once, in the order of the list. */
export function topicProjectBranch(
  arrangement: TopicProjectArrangement,
  slug: string,
): ReadonlyArray<TopicProject> {
  const rows = topicProjectRows(arrangement);
  const top = rows.findIndex((row) => row.project.slug === slug);
  const root = rows[top];
  if (root === undefined) return [];
  const branch = new Map([[slug, root.project]]);
  for (const row of rows.slice(top + 1)) {
    if (row.depth <= root.depth) break;
    branch.set(row.project.slug, row.project);
  }
  return [...branch.values()];
}

/** The projects that could take `slug` in, and whether it already shows there. */
export function topicProjectHomes(
  { projects, nesting }: TopicProjectArrangement,
  slug: string,
): ReadonlyArray<{ readonly project: TopicProject; readonly shown: boolean }> {
  const graph = topicProjectGraph(
    projects.map((project) => project.slug),
    nesting,
  );
  const under = new Set(topicProjectsUnder(graph, slug)).add(slug);
  return projects.flatMap((project) =>
    under.has(project.slug)
      ? []
      : [{ project, shown: graph.parents.get(slug)?.has(project.slug) === true }],
  );
}

export interface TopicProjectMove {
  readonly slug: string;
  /** What the moved row is under. Null at the top. */
  readonly from: string | null;
  readonly to: string | null;
  /** The project to stand next to there. At the end without one. */
  readonly beside?: { readonly slug: string; readonly placement: "before" | "after" } | undefined;
  /** Shows it there as well, instead of moving it. */
  readonly keep?: boolean | undefined;
}

export type TopicProjectArrangementChange = Pick<TopicProjectArrangement, "order" | "nesting">;

const isEverything = ({ everything }: TopicProjectNesting, slug: string) =>
  everything[slug]?.on === true;

/** What a move changes. Null when that is nothing, or would put a project under itself. */
export function planTopicProjectNest(
  arrangement: TopicProjectArrangement & { readonly now: number },
  { slug, from, to, beside, keep = false }: TopicProjectMove,
): TopicProjectArrangementChange | null {
  const { projects, nesting, now } = arrangement;
  const slugs = projects.map((project) => project.slug);
  if (!slugs.includes(slug) || (to !== null && !slugs.includes(to))) return null;
  const graph = topicProjectGraph(slugs, nesting);
  if (to === slug || (to !== null && topicProjectsUnder(graph, slug).includes(to))) return null;

  const links: Record<string, Record<string, TopicProjectLink>> = {};
  const write = (child: string, parent: string, link: Omit<TopicProjectLink, "at">, at = now) => {
    const held = nesting.links[child]?.[parent];
    // Clocks differ, and an older decision would lose to the one it replaces.
    (links[child] ??= {})[parent] = { ...link, at: Math.max(at, (held?.at ?? -1) + 1) };
  };
  const moves = from !== to;
  const parents = graph.parents.get(slug)!;
  const own = nesting.links[slug] ?? {};
  const remaining = new Set([...parents].flatMap(([parent, { linked }]) => (linked ? parent : [])));
  if (to !== null) remaining.delete(to);
  if (moves && !keep && from !== null) {
    remaining.delete(from);
    for (const [parent, { key }] of Object.entries(own)) {
      // One that is not listed only passes it on to the project it was under.
      if (key !== null && (parent === from || !slugs.includes(parent))) {
        write(slug, parent, { key: null });
      }
    }
  }

  const placed = own[to ?? ""]?.key != null;
  // There by default, with the general order and without a link that would outlive its reason.
  const byDefault =
    to !== null &&
    !placed &&
    !keep &&
    isEverything(nesting, to) &&
    !isEverything(nesting, slug) &&
    remaining.size === 0;
  if (moves && to === null) {
    for (const parent of slugs) {
      if (parent !== slug && isEverything(nesting, parent) && own[parent]?.hidden !== true) {
        write(slug, parent, { key: null, hidden: true });
      }
    }
    // It still shows under the others, so it has no place at the top.
    if (remaining.size > 0) return { order: {}, nesting: { links, everything: {} } };
  }
  if (byDefault && own[to]?.hidden === true) write(slug, to, { key: null });

  const group = projectsUnder(to, graph, arrangement);
  const rest = group.filter((project) => project.slug !== slug).map((project) => project.slug);
  const target = beside === undefined ? -1 : rest.indexOf(beside.slug);
  const position = target < 0 ? rest.length : target + (beside?.placement === "after" ? 1 : 0);
  const orderedSlugs = [...rest.slice(0, position), slug, ...rest.slice(position)];
  const joins = group.length === rest.length;
  if (
    !joins &&
    (beside === undefined || group.every((held, at) => held.slug === orderedSlugs[at]))
  ) {
    return moves ? { order: {}, nesting: { links, everything: {} } } : null;
  }
  const places = { ...placesUnder(to, arrangement) };
  if (joins) delete places[slug];
  const project = projects.find((candidate) => candidate.slug === slug)!;
  const changed = planTopicProjectPlaces({
    projects: joins ? [project, ...group] : group,
    order: places,
    orderedSlugs,
    slug,
    now,
  });
  const order: Record<string, TopicProjectOrder[string]> = {};
  for (const [id, { key, at }] of Object.entries(changed)) {
    const linked = to !== null && (id === slug ? !byDefault : nesting.links[id]?.[to]?.key != null);
    const decidedAt = id === slug ? Math.max(at, now) : at;
    if (linked) write(id, to, { key }, decidedAt);
    // The general place of one that joins was left out above, and this one must win over it.
    else order[id] = { key, at: Math.max(decidedAt, (arrangement.order[id]?.at ?? -1) + 1) };
  }
  return { order, nesting: { links, everything: {} } };
}

/** Takes `slug` out of the project it shows under, or keeps it out of one that shows everything. */
export function planTopicProjectRemoval(
  { nesting, now }: { readonly nesting: TopicProjectNesting; readonly now: number },
  slug: string,
  parent: string,
): TopicProjectNesting {
  const at = Math.max(now, (nesting.links[slug]?.[parent]?.at ?? -1) + 1);
  return {
    links: {
      [slug]: {
        [parent]: { key: null, ...(isEverything(nesting, parent) ? { hidden: true } : {}), at },
      },
    },
    everything: {},
  };
}

/** Makes a project show every other one, or stop. */
export const planTopicProjectEverything = (
  { nesting, now }: { readonly nesting: TopicProjectNesting; readonly now: number },
  slug: string,
  on: boolean,
): TopicProjectNesting => ({
  links: {},
  everything: { [slug]: { on, at: Math.max(now, (nesting.everything[slug]?.at ?? -1) + 1) } },
});

/** `nesting` without the decisions in `undone`, except where a newer one replaced them. */
export const withoutTopicProjectNesting = (
  nesting: TopicProjectNesting,
  undone: TopicProjectNesting,
): TopicProjectNesting =>
  mergeTopicProjectNestings([
    {
      links: Object.fromEntries(
        Object.entries(nesting.links).map(([slug, parents]) => [
          slug,
          Object.fromEntries(
            Object.entries(parents).filter(
              ([parent, link]) => undone.links[slug]?.[parent]?.at !== link.at,
            ),
          ),
        ]),
      ),
      everything: Object.fromEntries(
        Object.entries(nesting.everything).filter(
          ([slug, { at }]) => undone.everything[slug]?.at !== at,
        ),
      ),
    },
  ]);

/** Where a dragged project would go: into a row's project, or next to it. */
export interface TopicProjectDrop {
  /** The row the drop is shown on. */
  readonly rowKey: string;
  readonly where: "before" | "inside" | "after";
  /** How deep it would stand. */
  readonly depth: number;
  readonly move: TopicProjectMove;
}

/** The outer part of a row, where a drop goes next to it instead of into it. */
const EDGE = 0.28;

/** What letting go at `y` does, measured from the top of the first row. Null when that is nothing. */
export function topicProjectDropAt(input: {
  readonly arrangement: TopicProjectArrangement;
  readonly rows: ReadonlyArray<TopicProjectRow>;
  readonly heights: ReadonlyArray<number>;
  readonly dragged: TopicProjectRow;
  readonly y: number;
  /** False while no machine can save who shows under whom, which leaves the order among its own. */
  readonly canNest: boolean;
}): TopicProjectDrop | null {
  const { arrangement, rows, heights, dragged, canNest } = input;
  const { slug } = dragged.project;
  const from = dragged.parent?.slug ?? null;
  let top = 0;
  let index = 0;
  while (index < rows.length - 1 && input.y >= top + (heights[index] ?? 0)) {
    top += heights[index] ?? 0;
    index += 1;
  }
  const row = rows[index];
  if (row === undefined) return null;
  if (row.key === dragged.key || row.key.startsWith(`${dragged.key}/`)) return null;
  const at = (input.y - top) / (heights[index] || 1);
  const homes = new Set(topicProjectHomes(arrangement, slug).map(({ project }) => project.slug));
  const canGo = (to: string | null) => to === from || (canNest && (to === null || homes.has(to)));
  const target = row.project.slug;
  if (at > EDGE && at < 1 - EDGE && target !== from && canGo(target)) {
    return {
      rowKey: row.key,
      where: "inside",
      depth: row.depth + 1,
      move: { slug, from, to: target },
    };
  }
  const where = at < 0.5 ? "before" : "after";
  const next = rows[index + 1];
  // Right below an open project is the place before its first one.
  const opens = where === "after" && next !== undefined && next.depth > row.depth && canGo(target);
  const to = opens ? target : (row.parent?.slug ?? null);
  const beside = opens ? next.project.slug : target;
  if (!canGo(to) || beside === slug) return null;
  return {
    rowKey: row.key,
    where,
    depth: opens ? next.depth : row.depth,
    move: { slug, from, to, beside: { slug: beside, placement: opens ? "before" : where } },
  };
}
