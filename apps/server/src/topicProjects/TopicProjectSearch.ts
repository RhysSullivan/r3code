import {
  TOPIC_PROJECT_SEARCH_DEFAULT_LIMIT,
  TOPIC_PROJECT_SEARCH_MAX_LIMIT,
  type TopicProjectDoc,
  type TopicProjectSearchHit,
} from "@t3tools/contracts/topicProject";
import { foldSearchText } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";

const SNIPPET_CHARS = 500;
const TERM_SATURATION = 1.2;
const LENGTH_WEIGHT = 0.75;
const TITLE_BOOST = 2;
const TOKEN = /[\p{L}\p{N}]+/gu;

const STOP_WORDS = new Set(
  "a an and are as at be by do does for from how in is it of on or our that the this to was we what when where which who why with you your".split(
    " ",
  ),
);

const fold = (word: string) => {
  const folded = foldSearchText(word);
  return folded.length > 3 && folded.endsWith("s") && !folded.endsWith("ss")
    ? folded.slice(0, -1)
    : folded;
};

const wordsOf = (text: string) => Array.from(text.matchAll(TOKEN), (match) => fold(match[0]));

/** Meaningful words of a query, or all of them when it has only common ones. */
const queryTerms = (query: string) => {
  const words = [...new Set(wordsOf(query))];
  const meaningful = words.filter((word) => !STOP_WORDS.has(word));
  return meaningful.length > 0 ? meaningful : words;
};

interface Match {
  readonly term: string;
  readonly offset: number;
}

const scan = (text: string, terms: ReadonlySet<string>) => {
  const matches: Match[] = [];
  let length = 0;
  for (const token of text.matchAll(TOKEN)) {
    length += 1;
    const term = fold(token[0]);
    if (terms.has(term)) matches.push({ term, offset: token.index });
  }
  return { matches, length };
};

/** The stretch of text whose matches are worth most, cut at word boundaries. */
const snippetOf = (
  text: string,
  matches: ReadonlyArray<Match>,
  weight: (term: string) => number,
) => {
  const counts = new Map<string, number>();
  let start = 0;
  let value = 0;
  let best = { value: -1, from: 0, to: 0 };
  for (const [index, match] of matches.entries()) {
    const seen = counts.get(match.term) ?? 0;
    counts.set(match.term, seen + 1);
    // A repeated word says little; a second query word says a lot.
    value += seen === 0 ? weight(match.term) : 0.01;
    while (match.offset - matches[start]!.offset > SNIPPET_CHARS * 0.8) {
      const { term } = matches[start]!;
      const left = counts.get(term)! - 1;
      counts.set(term, left);
      value -= left === 0 ? weight(term) : 0.01;
      start += 1;
    }
    if (value > best.value) best = { value, from: start, to: index };
  }
  const first = matches[best.from]?.offset ?? 0;
  const last = matches[best.to]?.offset ?? 0;
  const padding = Math.max(0, (SNIPPET_CHARS - (last - first)) / 2);
  let from = Math.max(0, Math.floor(first - padding));
  let to = Math.min(text.length, from + SNIPPET_CHARS);
  from = Math.max(0, Math.min(from, to - SNIPPET_CHARS));
  if (from > 0) {
    const space = text.slice(from, first).search(/\s/u);
    if (space !== -1) from += space;
  }
  if (to < text.length) {
    const space = text.slice(last, to).search(/\s\S*$/u);
    if (space > 0) to = last + space;
  }
  const body = text.slice(from, to).toWellFormed().trim();
  return `${from > 0 ? "…" : ""}${body}${to < text.length ? "…" : ""}`;
};

/** Ranks whole documents by BM25, with file names counting extra. Reads one document at a time. */
export const searchTopicProjectDocs = Effect.fn("TopicProjectSearch.search")(function* <E>(input: {
  readonly docs: ReadonlyArray<TopicProjectDoc>;
  readonly read: (doc: TopicProjectDoc) => Effect.Effect<string, E>;
  readonly query: string;
  readonly limit?: number;
}) {
  const terms = queryTerms(input.query);
  if (terms.length === 0 || input.docs.length === 0) return [];
  const termSet = new Set(terms);
  const scanned: Array<{
    readonly doc: TopicProjectDoc;
    readonly frequencies: ReadonlyMap<string, number>;
    readonly titleTerms: ReadonlySet<string>;
    readonly length: number;
  }> = [];
  for (const doc of input.docs) {
    const { matches, length } = scan(yield* input.read(doc), termSet);
    const frequencies = new Map<string, number>();
    for (const { term } of matches) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    scanned.push({
      doc,
      frequencies,
      titleTerms: new Set(wordsOf(doc.fileName).filter((word) => termSet.has(word))),
      length,
    });
    // Tokenizing megabytes would otherwise hold up every other request.
    yield* Effect.yieldNow;
  }

  const averageLength = scanned.reduce((sum, doc) => sum + doc.length, 0) / scanned.length || 1;
  const rarity = new Map(
    terms.map((term) => {
      const holders = scanned.filter(
        (doc) => doc.frequencies.has(term) || doc.titleTerms.has(term),
      ).length;
      return [term, Math.log(1 + (scanned.length - holders + 0.5) / (holders + 0.5))];
    }),
  );
  const weight = (term: string) => rarity.get(term) ?? 0;

  const ranked = scanned
    .map((entry) => {
      let score = 0;
      for (const term of terms) {
        const frequency = entry.frequencies.get(term) ?? 0;
        const norm =
          TERM_SATURATION * (1 - LENGTH_WEIGHT + (LENGTH_WEIGHT * entry.length) / averageLength);
        score += weight(term) * ((frequency * (TERM_SATURATION + 1)) / (frequency + norm));
        if (entry.titleTerms.has(term)) score += weight(term) * TITLE_BOOST;
      }
      return { ...entry, score };
    })
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id))
    .slice(
      0,
      Math.min(input.limit ?? TOPIC_PROJECT_SEARCH_DEFAULT_LIMIT, TOPIC_PROJECT_SEARCH_MAX_LIMIT),
    );

  return yield* Effect.forEach(ranked, ({ doc, score }) =>
    Effect.map(input.read(doc), (text): TopicProjectSearchHit => ({
      docId: doc.id,
      fileName: doc.fileName,
      kind: doc.kind,
      score: Math.round(score * 1000) / 1000,
      snippet: snippetOf(text, scan(text, termSet).matches, weight),
    })),
  );
});
