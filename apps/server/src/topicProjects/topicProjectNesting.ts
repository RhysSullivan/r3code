import type { TopicProjectLink } from "@t3tools/contracts/topicProject";
import { generateSpreadPinOrderKeys, pinOrderKeyBetween } from "@t3tools/shared/pinOrderKey";
import { topicProjectGraph, topicProjectsUnder } from "@t3tools/shared/topicProjectGraph";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as TopicProjectStore from "./TopicProjectStore.ts";

/** What an agent asked for cannot be done, and why. */
export class TopicProjectNestingRefusedError extends Schema.TaggedError<TopicProjectNestingRefusedError>()(
  "TopicProjectNestingRefusedError",
  { reason: Schema.Literals(["unknown", "loop"]), slug: Schema.String, other: Schema.String },
) {
  override get message(): string {
    return this.reason === "unknown"
      ? `Nothing was moved: there is no project ${this.other}.`
      : `Nothing was moved: ${this.other} is ${this.other === this.slug ? "the same project" : `already under ${this.slug}`}.`;
  }
}

/** Every project any machine told this one about, so also those it does not have itself. */
const readArrangement = Effect.fn("topicProjectNesting.readArrangement")(function* () {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const nesting = yield* store.nesting;
  const known = new Set([
    ...(yield* store.records).map(({ slug }) => slug),
    ...Object.keys(yield* store.order),
    ...Object.entries(nesting.links).flatMap(([slug, parents]) => [slug, ...Object.keys(parents)]),
    ...Object.keys(nesting.everything),
  ]);
  return { store, nesting, known, graph: topicProjectGraph(known, nesting) };
});

export const readGraph = Effect.map(readArrangement(), ({ graph, known, nesting }) => ({
  graph,
  known,
  nesting,
}));

/** Shows a project under others, takes it out of some, or has it show every project. */
export const changeNesting = Effect.fn("topicProjectNesting.changeNesting")(function* (
  slug: string,
  input: {
    readonly showUnder?: ReadonlyArray<string> | undefined;
    readonly hideFrom?: ReadonlyArray<string> | undefined;
    readonly showsEverything?: boolean | undefined;
  },
) {
  const { showUnder = [], hideFrom = [], showsEverything } = input;
  const { store, nesting, known, graph } = yield* readArrangement();
  const under = new Set([slug, ...topicProjectsUnder(graph, slug)]);
  for (const other of [...showUnder, ...hideFrom]) {
    if (!known.has(other)) {
      return yield* new TopicProjectNestingRefusedError({ reason: "unknown", slug, other });
    }
  }
  const loop = showUnder.find((other) => under.has(other));
  if (loop !== undefined) {
    return yield* new TopicProjectNestingRefusedError({ reason: "loop", slug, other: loop });
  }
  const now = yield* Clock.currentTimeMillis;
  const showsAll = (other: string) => nesting.everything[other]?.on === true;
  const held = nesting.links[slug] ?? {};
  const links: Record<string, TopicProjectLink> = {};
  const decide = (parent: string, link: Omit<TopicProjectLink, "at">) => {
    links[parent] = { ...link, at: Math.max(now, (held[parent]?.at ?? -1) + 1) };
  };
  for (const parent of hideFrom) {
    decide(parent, { key: null, ...(showsAll(parent) ? { hidden: true } : {}) });
  }
  const elsewhere = [...(graph.parents.get(slug) ?? [])].some(
    ([parent, { linked }]) => linked && !hideFrom.includes(parent) && !showUnder.includes(parent),
  );
  for (const parent of showUnder) {
    if (held[parent]?.key != null) continue;
    if (showsAll(parent) && !elsewhere && showUnder.length === 1) {
      decide(parent, { key: null });
      continue;
    }
    const last = Object.values(nesting.links)
      .flatMap((parents) => parents[parent]?.key ?? [])
      .sort()
      .at(-1);
    decide(parent, {
      key: pinOrderKeyBetween(last ?? null, null) ?? generateSpreadPinOrderKeys(1)[0]!,
    });
  }
  yield* store.nest({
    links: Object.keys(links).length === 0 ? {} : { [slug]: links },
    everything:
      showsEverything === undefined
        ? {}
        : {
            [slug]: {
              on: showsEverything,
              at: Math.max(now, (nesting.everything[slug]?.at ?? -1) + 1),
            },
          },
  });
});
