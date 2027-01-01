import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { searchableThreadCondition } from "../orchestration-v2/messageSearchIndex.ts";
import {
  buildSearchSnippet,
  captainMessagesQuery,
  SHOWN_MESSAGE_CONDITION,
} from "../orchestration-v2/ThreadSearch.ts";
import { withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import { type AgentGroup, isoTime, PRIVATE_WAKE_PATTERN, WAKE_PREFIX } from "./agentGroups.ts";

const decodeCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Tuple([Schema.NullOr(Schema.String), Schema.Unknown])),
);

/** Binds a list as one parameter. */
const listJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const DAY_MS = 86_400_000;
const MAX_WORDS = 12;
/** The best chat messages by the index's own word ranking, which this one then ranks again. */
const CHAT_CANDIDATES = 200;
const GROUP_CANDIDATES = 2_000;
/** About what an average message is long. */
const TYPICAL_LENGTH = 700;
/** A hit holds at least this share of the question's words, rare ones counting more. */
const MIN_COVERAGE = 0.3;
/** An outcome that answers at least this share of the question goes before everything else. */
const OUTCOME_COVERAGE = 0.5;

const STOP_WORDS: ReadonlySet<string> = new Set(
  "a an the is are was were be been do does did can could may might will would shall should have has had i you we they he she it me my our your their its this that these those there here of to in on at by for from with as and or but not no if then than so yet when who whom which what why how where any some all who's what's about into over up out just still ever did anyone anybody someone".split(
    " ",
  ),
);

const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("’", "'").toLowerCase();

/** The question's words, cut to their stems, so "restarts" finds "restarted". */
export const searchWords = (query: string): ReadonlyArray<string> => {
  const words = (fold(query).match(/[\p{L}\p{N}][\p{L}\p{N}._/-]*/gu) ?? []).map((word) =>
    word.replace(/[._/-]+$/u, ""),
  );
  const telling = words.filter((word) => !STOP_WORDS.has(word));
  return [
    ...new Set(
      (telling.length === 0 ? words : telling).map((word) => {
        const stem = word.replace(/(?:ing|ed|es|s)$/u, "");
        return stem.length >= 4 && /^\p{L}+$/u.test(word) ? stem : word;
      }),
    ),
  ].slice(0, MAX_WORDS);
};

const startsOfWord = (text: string, word: string) => {
  let count = 0;
  let first = -1;
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) {
    if (at > 0 && /[\p{L}\p{N}]/u.test(text[at - 1]!)) continue;
    if (first === -1) first = at;
    count++;
  }
  return { count, first };
};

interface Weighted {
  readonly word: string;
  /** How telling the word is: rare ones weigh more. */
  readonly weight: number;
}

/** How well a text answers the question, as search engines rank words (BM25), and where to look. */
export const scoreText = (text: string, words: ReadonlyArray<Weighted>) => {
  const folded = fold(text);
  let score = 0;
  let covered = 0;
  let best = { at: 0, weight: 0 };
  for (const { word, weight } of words) {
    const { count, first } = startsOfWord(folded, word);
    if (count === 0) continue;
    covered += weight;
    score +=
      (weight * count * 2.2) / (count + 1.2 * (0.25 + (0.75 * text.length) / TYPICAL_LENGTH));
    if (weight > best.weight) best = { at: first, weight };
  }
  const total = words.reduce((sum, { weight }) => sum + weight, 0);
  return { score, coverage: total === 0 ? 0 : covered / total, at: best.at };
};

/** Newer answers go first among equals: half as much again today, halving every three days. */
const recency = (at: number, now: number) =>
  1 + 0.5 * 0.5 ** (Math.max(0, now - at) / (3 * DAY_MS));

export interface MessageHit {
  readonly threadId: ThreadId;
  /** The group it was posted in. Absent for an ordinary chat. */
  readonly group?: AgentGroup;
  readonly title: string;
  readonly from: "user" | "agent";
  /** The agent that posted it in a group. */
  readonly senderThreadId?: ThreadId;
  readonly at: string;
  /** This is what the group settled, not one of its posts. */
  readonly isOutcome: boolean;
  readonly text: string;
}

interface Row {
  readonly threadId: string;
  readonly title: string | null;
  readonly text: string | null;
  readonly byUser: number;
  readonly senderThreadId: string | null;
  readonly at: string | null;
}

/** Searches what agents and the user wrote, for agents. */
export class AgentMessageSearch extends Context.Service<
  AgentMessageSearch,
  {
    readonly search: (
      query: string,
      groups: ReadonlyArray<AgentGroup>,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<MessageHit>, SqlError.SqlError>;
  }
>()("t3/agentGroups/AgentMessageSearch") {}

/**
 * Searches public group chats and the ordinary chats thread search covers, best answers first, one
 * hit a chat. Only the ids of public groups go into the query, so a private group's posts are never
 * read, counted or ranked here, and turns that worked in one are left out. Nothing is written.
 */
const searchMessages = Effect.fn("agentGroups.searchMessages")(function* (
  query: string,
  groups: ReadonlyArray<AgentGroup>,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* Clock.currentTimeMillis;
  const words = searchWords(query);
  if (words.length === 0) return [];
  const quoted = (word: string) => `"${word.replaceAll('"', '""')}"`;
  // The index holds runs of three letters, so shorter words only count in what the others find.
  const indexed = words.filter((word) => Array.from(word).length >= 3);

  // A server whose SQLite has no text index searches the groups alone.
  const counts = yield* sql<{ readonly word: string; readonly count: number }>`
    SELECT word.value AS word, (
      SELECT count(*) FROM (
        SELECT 1 FROM orchestration_v2_message_search
        WHERE orchestration_v2_message_search MATCH '"' || replace(word.value, '"', '""') || '"'
        LIMIT 5000
      )
    ) AS count
    FROM json_each(${listJson(indexed)}) AS word
  `.pipe(Effect.orElseSucceed(() => []));
  const [size] = yield* sql<{ readonly count: number }>`
    SELECT count(*) AS count FROM orchestration_v2_message_search_docsize
  `.pipe(Effect.orElseSucceed(() => []));
  const total = Math.max(1, size?.count ?? 0);
  const countOf = new Map(counts.map(({ word, count }) => [word, count]));
  const weighted = words.map((word): Weighted => {
    const count = Math.min(total, countOf.get(word) ?? total / 20);
    return { word, weight: Math.log(1 + (total - count + 0.5) / (count + 0.5)) };
  });

  // Turns that worked in a private group, or that one of its mentions started.
  const privateRuns = sql`
    SELECT value AS run_id FROM json_each(${listJson(groups.flatMap((group) => group.privateRuns))})
    UNION
    SELECT wake.run_id FROM orchestration_v2_projection_messages AS wake
    -- The range is what the index can seek; the pattern alone would read every message.
    WHERE wake.message_id >= ${WAKE_PREFIX} AND wake.message_id < ${`${WAKE_PREFIX}~`}
      AND wake.message_id LIKE ${PRIVATE_WAKE_PATTERN}
      AND wake.run_id IS NOT NULL
  `;

  const chats =
    indexed.length === 0 || size === undefined
      ? []
      : yield* sql<Row>`
          WITH eligible AS MATERIALIZED (
            SELECT threads.thread_id, json_extract(threads.payload_json, '$.title') AS title
            FROM orchestration_v2_projection_threads AS threads
            INNER JOIN projection_projects AS projects ON projects.project_id = threads.project_id
            WHERE ${searchableThreadCondition(sql, "threads")} AND projects.deleted_at IS NULL
          ),
          private_runs AS MATERIALIZED (${privateRuns}),
          hits AS MATERIALIZED (
            SELECT rowid AS id, bm25(orchestration_v2_message_search) AS rank
            FROM orchestration_v2_message_search
            WHERE orchestration_v2_message_search MATCH ${indexed.map(quoted).join(" OR ")}
          )
          SELECT
            messages.thread_id AS "threadId",
            eligible.title AS title,
            COALESCE(messages.search_text, json_extract(messages.payload_json, '$.text')) AS text,
            messages.role = 'user' AS "byUser",
            NULL AS "senderThreadId",
            messages.created_at AS at
          FROM hits
          INNER JOIN orchestration_v2_projection_messages AS messages ON messages.rowid = hits.id
          INNER JOIN eligible ON eligible.thread_id = messages.thread_id
          WHERE messages.streaming = 0
            AND NOT EXISTS (SELECT 1 FROM private_runs WHERE private_runs.run_id = messages.run_id)
            ${sql.literal(SHOWN_MESSAGE_CONDITION)}
          ORDER BY hits.rank
          LIMIT ${CHAT_CANDIDATES}
        `;

  // What captains told the user sits outside the index, in a list short enough to read.
  const captains = (yield* sql<{
    readonly threadId: string;
    readonly title: string | null;
    readonly call: string;
    readonly sentAt: string;
  }>`
    SELECT sent.*, json_extract(threads.payload_json, '$.title') AS title
    FROM (${captainMessagesQuery(sql, { projectIds: null, excludedThreadIds: "[]" })}) AS sent
    INNER JOIN orchestration_v2_projection_threads AS threads ON threads.thread_id = sent."threadId"
    INNER JOIN orchestration_v2_projection_turn_items AS item ON item.turn_item_id = sent."itemId"
    WHERE NOT EXISTS (
      SELECT 1 FROM (${privateRuns}) AS private_runs WHERE private_runs.run_id = item.run_id
    )
  `).flatMap(({ threadId, title, call, sentAt }): ReadonlyArray<Row> => {
    const [toolName, output] = decodeCall(call);
    const text = sentMessageFromToolItem({ toolName, output });
    return text === undefined
      ? []
      : [{ threadId, title, text, byUser: 0, senderThreadId: null, at: sentAt }];
  });

  const byThread = new Map(
    groups.flatMap((group) => (group.private ? [] : [[group.threadId as string, group] as const])),
  );
  const posts =
    byThread.size === 0
      ? []
      : yield* sql<Row>`
          SELECT * FROM (
            SELECT
              message.thread_id AS "threadId",
              NULL AS title,
              json_extract(message.payload_json, '$.text') AS text,
              json_extract(message.payload_json, '$.createdBy') IS 'user' AS "byUser",
              json_extract(message.payload_json, '$.senderThreadId') AS "senderThreadId",
              message.created_at AS at
            FROM orchestration_v2_projection_messages AS message
            WHERE message.thread_id IN (
              SELECT value FROM json_each(${listJson([...byThread.keys()])})
            )
          ) AS post
          WHERE EXISTS (
            SELECT 1 FROM json_each(${listJson(words)}) AS word
            WHERE instr(lower(post.text), word.value) > 0
          )
          ORDER BY at DESC
          LIMIT ${GROUP_CANDIDATES}
        `;

  const best = new Map<string, { hit: MessageHit; score: number; first: boolean }>();
  const consider = (hit: MessageHit, searched: string) => {
    const { score, coverage, at } = scoreText(searched, weighted);
    if (coverage < MIN_COVERAGE) return;
    const at_ = Date.parse(hit.at) || 0;
    const ranked = {
      hit: { ...hit, text: hit.isOutcome ? hit.text : buildSearchSnippet(hit.text, at) },
      score: score * recency(at_, now),
      first: hit.isOutcome && coverage >= OUTCOME_COVERAGE,
    };
    const kept = best.get(hit.threadId);
    if (
      kept === undefined ||
      (ranked.first && !kept.first) ||
      (ranked.first === kept.first && ranked.score > kept.score)
    ) {
      best.set(hit.threadId, ranked);
    }
  };
  for (const row of [...chats, ...captains, ...posts]) {
    if (row.text === null) continue;
    const text = row.text.includes("/hooks/") ? withoutWebhookUrlToken(row.text) : row.text;
    const group = byThread.get(row.threadId);
    consider(
      {
        threadId: row.threadId as ThreadId,
        ...(group === undefined ? {} : { group }),
        title: group?.name ?? row.title ?? "",
        from: row.byUser === 1 ? "user" : "agent",
        ...(row.senderThreadId === null ? {} : { senderThreadId: row.senderThreadId as ThreadId }),
        at: row.at ?? "",
        isOutcome: false,
        text,
      },
      // A post says little without what its group is about.
      group === undefined ? text : `${text}\n${group.name}`,
    );
  }
  for (const group of byThread.values()) {
    if (group.outcome === undefined || group.closedAt === undefined) continue;
    consider(
      {
        threadId: group.threadId,
        group,
        title: group.name,
        from: "agent",
        at: isoTime(group.closedAt),
        isOutcome: true,
        text: group.outcome,
      },
      `${group.name}\n${group.purpose}\n${group.outcome}`,
    );
  }
  return [...best.values()]
    .toSorted((left, right) => Number(right.first) - Number(left.first) || right.score - left.score)
    .slice(0, limit)
    .map(({ hit }) => hit);
});

export const layer = Layer.effect(
  AgentMessageSearch,
  Effect.map(SqlClient.SqlClient, (sql) =>
    AgentMessageSearch.of({
      search: Effect.fn("AgentMessageSearch.search")((query, groups, limit) =>
        searchMessages(query, groups, limit).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      ),
    }),
  ),
);
