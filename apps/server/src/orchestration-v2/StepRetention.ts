// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous digest of ten rows at most.
import * as NodeCrypto from "node:crypto";

import { OrchestrationV2TurnItemJson } from "@t3tools/contracts/orchestrationV2";
import { MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  commandIndicatesFailure,
  compactDynamicToolOutput,
  toolOutputImages,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "./ProjectionStore.ts";
import { DEFERRED_WORK_ITEM_TYPES, STEP_NODE_ITEM_TYPES } from "./threadHistoryPaging.ts";
import { expireToolItemOutput } from "./toolItemStorage.ts";

// A subagent's answer is stored in its parent, so its own steps age out first.
const SUBAGENT_IDLE_DAYS = 2;
const THREAD_IDLE_DAYS = 30;
// Agents still look up output from just before a compaction for some hours after it.
const COMPACTED_OUTPUT_DAYS = 2;

const THREAD_PAGE_SIZE = 500;
// Bounds how long one statement holds the writer; see PURGE_BATCH_SIZE in ProjectionMaintenance.
const STEP_BATCH_SIZE = 50;
const NODE_PAGE_SIZE = 200;
// Each of these rows can hold megabytes, and a page is parsed in one go.
const OUTPUT_PAGE_SIZE = 10;
// Smaller rows save less than the write costs.
const MIN_EXPIRED_ITEM_BYTES = 4 * 1024;
// Some tools wrap a picture or a failure in text, where `toolOutputImages` and
// `compactDynamicToolOutput` do not find it, and some encoders break lines anywhere. Output that
// only mentions one stays as well.
const KEPT_IN_TEXT = [
  // How a PNG, JPEG, GIF or WebP begins in base64.
  /iVBORw0KGgo|(?:[/_]|%2F|u002F)9j(?:[/_]|%2F|u002F)|R0lGOD|UklGR/i,
  /data(?::|%3A|u003A)image|"(?:(?:mime|media|content)_?)?type":"(?:input_)?image/i,
  /"is_?error":true|"_tag":"OrchestratorMcpFailure"|"error":(?!null)/i,
];
const holdsPictureOrFailure = (text: string) => {
  const plain = text.replace(/\s+|\\+[nrt]?/g, "");
  return KEPT_IN_TEXT.some((pattern) => pattern.test(plain));
};

const decodeItem = Schema.decodeUnknownOption(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encodeItem = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));

/** Names the row that holds the newest compaction whose earlier output is already gone. */
export const expiredOutputMark = (threadId: string) => `expired-output:${threadId}`;

/** Names the row that remembers which state of an idle thread already lost its output. */
export const idleOutputMark = (threadId: string) => `idle-output:${threadId}`;

/** CTE of threads whose history a live run fork, or a fork of it, still shows, or a pending merge-back reads. */
export const shownThreads = (sql: SqlClient.SqlClient) => sql`shown(thread_id) AS (
    SELECT CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.forkedFrom.threadId') END
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL
      AND (CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.forkedFrom.type') END) = 'run'
    UNION
    SELECT transfer.source_thread_id
    FROM orchestration_v2_projection_context_transfers AS transfer
    JOIN orchestration_v2_projection_threads AS target
      ON target.thread_id = transfer.target_thread_id
    WHERE transfer.type = 'merge_back' AND transfer.status = 'pending'
      AND target.deleted_at IS NULL
    UNION
    SELECT CASE WHEN json_valid(fork.payload_json)
      THEN CASE WHEN json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
        THEN json_extract(fork.payload_json, '$.forkedFrom.threadId') END
      -- A damaged fork row no longer names its source, but the transfer that made the fork does.
      ELSE (
        SELECT transfer.source_thread_id
        FROM orchestration_v2_projection_context_transfers AS transfer
        WHERE transfer.type = 'fork' AND transfer.target_thread_id = fork.thread_id
      ) END
    FROM shown
    JOIN orchestration_v2_projection_threads AS fork ON fork.thread_id = shown.thread_id
  )`;

/**
 * Deletes tool calls, their output and reasoning that nobody reads anymore. Messages, answers,
 * failed steps, checkpoints and anything the timeline shows inline stay.
 */
export const makeStepRetention = (sql: SqlClient.SqlClient) => {
  const stepTypes = sql.in(DEFERRED_WORK_ITEM_TYPES);
  // Both rules check this again in their write, since a pass runs for hours beside new forks.
  const protectedThread = sql`(
    -- Side chats keep their steps, as the user docs promise.
    -- A damaged row may be a side chat.
    CASE WHEN json_valid(thread.payload_json)
      THEN json_extract(thread.payload_json, '$.lineage.sideChat') IS 1 ELSE 1 END
    OR thread.thread_id IN (
      WITH RECURSIVE ${shownThreads(sql)}
      SELECT thread_id FROM shown WHERE thread_id IS NOT NULL
    )
  )`;
  // A provider's own subagent works in turns without a run.
  const working = sql`(
    EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs AS run
      WHERE run.thread_id = thread.thread_id
        AND run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
    )
    OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_nodes AS root
        INDEXED BY orchestration_v2_projection_nodes_live_idx
      WHERE root.thread_id = thread.thread_id AND root.kind = 'root_turn' AND root.run_id IS NULL
        AND root.status IN ('pending', 'starting', 'running', 'waiting')
    )
  )`;

  // Deleting a thread frees the recording that a preview_recording_stop result names.
  const unread = sql`status IN ('completed', 'interrupted', 'cancelled')
    AND inline_work_output = 0
    AND NOT (type = 'dynamic_tool'
      AND CASE WHEN json_valid(payload_json)
        THEN COALESCE(json_extract(payload_json, '$.toolName'), '') LIKE '%preview_recording_stop'
        ELSE 1 END)`;

  const deleteIdleSteps = Effect.fnUntraced(function* (
    now: DateTime.Utc,
    betweenPages: Effect.Effect<void>,
  ) {
    const idleSince = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
    let deleted = 0;
    for (let cursor = 0; ;) {
      const threads = yield* sql<{
        readonly row_id: number;
        readonly thread_id: string;
        readonly updated_at: string;
        readonly idle: number;
      }>`
        SELECT thread.rowid AS row_id, thread.thread_id, thread.updated_at,
          thread.deleted_at IS NULL
            AND thread.updated_at <= CASE
              WHEN CASE WHEN json_valid(thread.payload_json)
                THEN json_extract(thread.payload_json, '$.lineage.relationshipToParent') = 'subagent'
                  OR (json_type(thread.payload_json, '$.delegatedFrom') = 'object'
                    AND json_extract(thread.payload_json, '$.delegatedFrom.takenOver') IS NOT 1) END
              THEN ${idleSince(SUBAGENT_IDLE_DAYS)} ELSE ${idleSince(THREAD_IDLE_DAYS)}
            END
            AND NOT ${protectedThread} AND NOT ${working}
            -- Most idle threads were emptied by an earlier pass; do not open a write for them.
            AND EXISTS (
              SELECT 1 FROM orchestration_v2_projection_turn_items
                INDEXED BY orchestration_v2_projection_turn_items_thread_type_idx
              WHERE thread_id = thread.thread_id AND type IN ${stepTypes} AND ${unread}
            ) AS idle
        FROM orchestration_v2_projection_threads AS thread
        WHERE thread.rowid > ${cursor}
        ORDER BY thread.rowid LIMIT ${THREAD_PAGE_SIZE}
      `.pipe(NodeSqliteClient.readOnly);
      yield* betweenPages;
      for (const thread of threads) {
        if (thread.idle !== 1) continue;
        for (;;) {
          const removed = yield* sql.withTransaction(
            Effect.gen(function* () {
              const rows = yield* sql<{ readonly id: string; readonly node_id: string | null }>`
                DELETE FROM orchestration_v2_projection_turn_items
                WHERE rowid IN (
                  SELECT rowid FROM orchestration_v2_projection_turn_items
                    INDEXED BY orchestration_v2_projection_turn_items_thread_type_idx
                  WHERE thread_id = ${thread.thread_id} AND type IN ${stepTypes} AND ${unread}
                  LIMIT ${STEP_BATCH_SIZE}
                )
                  -- The thread may have woken or been forked since it was read.
                  AND EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_threads AS thread
                    WHERE thread.thread_id = ${thread.thread_id}
                      AND thread.updated_at = ${thread.updated_at}
                      AND NOT ${protectedThread} AND NOT ${working}
                  )
                RETURNING turn_item_id AS id, node_id
              `;
              if (rows.length === 0) return 0;
              yield* sql`
                DELETE FROM orchestration_v2_turn_item_positions
                WHERE thread_id = ${thread.thread_id}
                  AND turn_item_id IN ${sql.in(rows.map((row) => row.id))}
              `;
              yield* sql`
                DELETE FROM orchestration_v2_projection_nodes
                WHERE node_id IN ${sql.in(rows.flatMap((row) => row.node_id ?? []))}
                  AND kind IN ('tool_call', 'reasoning')
              `;
              return rows.length;
            }),
          );
          deleted += removed;
          yield* Effect.yieldNow;
          yield* betweenPages;
          if (removed < STEP_BATCH_SIZE) break;
        }
      }
      const last = threads.at(-1);
      if (last === undefined || threads.length < THREAD_PAGE_SIZE) return deleted;
      cursor = last.row_id;
    }
  });

  const expireCompactedOutput = Effect.fnUntraced(function* (
    now: DateTime.Utc,
    betweenPages: Effect.Effect<void>,
  ) {
    const cutoff = DateTime.formatIso(DateTime.subtract(now, { days: COMPACTED_OUTPUT_DAYS }));
    const oldCompaction = sql`
      compaction.type = 'compaction' AND compaction.status = 'completed'
      AND compaction.updated_at <= ${cutoff}
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs AS run
        WHERE run.run_id = compaction.run_id AND run.status = 'rolled_back'
      )`;
    // A scheduled task or another provider compacts only its own conversation.
    const compactedPast = sql`EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS compaction
        INDEXED BY orchestration_v2_projection_turn_items_thread_type_idx
      WHERE compaction.thread_id = item.thread_id AND ${oldCompaction}
        AND compaction.provider_thread_id IS item.provider_thread_id
        AND compaction.ordinal > item.ordinal
        -- A command can start before a compaction and print its result after it.
        AND compaction.updated_at >= item.updated_at
    )`;
    const threads = yield* sql<{
      readonly thread_id: string;
      readonly after: number;
      readonly before: number;
    }>`
      SELECT * FROM (
        SELECT thread.thread_id,
          COALESCE((
            SELECT last_sequence FROM orchestration_v2_projection_metadata
            WHERE projection_name = ${expiredOutputMark("")} || thread.thread_id
          ), -1) AS after,
          (
            SELECT MAX(compaction.ordinal) FROM orchestration_v2_projection_turn_items AS compaction
              INDEXED BY orchestration_v2_projection_turn_items_thread_type_idx
            WHERE compaction.thread_id = thread.thread_id AND ${oldCompaction}
          ) AS before
        FROM orchestration_v2_projection_threads AS thread
        WHERE thread.deleted_at IS NULL AND NOT ${protectedThread}
      ) WHERE before > after
    `.pipe(NodeSqliteClient.readOnly);
    let expired = 0;
    for (const { thread_id: threadId, after, before } of threads) {
      yield* betweenPages;
      const mark = (ordinal: number) => sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name, schema_version, last_sequence, updated_at
        ) VALUES (
          ${expiredOutputMark(threadId)}, ${ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
          ${ordinal}, ${DateTime.formatIso(now)}
        )
        ON CONFLICT (projection_name) DO UPDATE SET
          last_sequence = excluded.last_sequence, updated_at = excluded.updated_at
      `;
      for (let cursor = after; ;) {
        const rows = yield* sql<{
          readonly row_id: number;
          readonly ordinal: number;
          readonly payload_json: string;
        }>`
          SELECT rowid AS row_id, ordinal, payload_json
          FROM orchestration_v2_projection_turn_items AS item
            INDEXED BY orchestration_v2_projection_turn_items_window_ordinal_idx
          WHERE thread_id = ${threadId} AND ordinal > ${cursor} AND ordinal < ${before}
            AND inline_work_output >= 0
            AND type IN ('command_execution', 'dynamic_tool')
            AND octet_length(payload_json) > ${MIN_EXPIRED_ITEM_BYTES} AND ${unread}
            AND ${compactedPast}
          ORDER BY ordinal LIMIT ${OUTPUT_PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const updates = rows.flatMap((row) => {
          const item = decodeItem(row.payload_json);
          if (item._tag === "None") return [];
          if (item.value.type !== "command_execution" && item.value.type !== "dynamic_tool")
            return [];
          const payload = encodeItem(expireToolItemOutput(item.value));
          return [
            sql`
            UPDATE orchestration_v2_projection_turn_items AS item SET payload_json = ${payload}
            WHERE item.rowid = ${row.row_id} AND item.thread_id = ${threadId}
              AND item.payload_json = ${row.payload_json} AND ${compactedPast}
              AND EXISTS (
                SELECT 1 FROM orchestration_v2_projection_threads AS thread
                WHERE thread.thread_id = item.thread_id AND NOT ${protectedThread}
              )
          `,
          ];
        });
        const done = rows.length < OUTPUT_PAGE_SIZE;
        cursor = rows.at(-1)?.ordinal ?? cursor;
        yield* sql.batch([...updates, mark(done ? before : cursor)]).pipe(sql.withTransaction);
        expired += updates.length;
        yield* Effect.yieldNow;
        yield* betweenPages;
        if (done) break;
      }
    }
    return expired;
  });

  // Someone still owes this thread an answer, or it owes one: a question to the user, background
  // work, a subagent, or its own result.
  const owed = sql`(
    subagent.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back')
    OR subagent.completion_delivery_state IN ('pending', 'claimed')
    -- A child's result is published before its delivery is planned.
    OR (subagent.origin = 'app_owned' AND subagent.completion_delivery_state IS NULL)
  )`;
  const waits = sql`(
    CASE WHEN json_valid(thread.payload_json)
      THEN json_extract(thread.payload_json, '$.userNotification.waits') IS 1
        OR EXISTS (
          SELECT 1 FROM json_each(thread.payload_json, '$.pullRequests') AS link
          WHERE json_type(link.value, '$.watch') = 'object'
        )
      ELSE 1 END
    -- A command that outlived its turn, or a link request without an answer.
    OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_active_ordinal_idx
      WHERE item.thread_id = thread.thread_id AND item.status IN ('pending', 'running', 'waiting')
    )
    OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_subagents AS subagent
      WHERE subagent.thread_id = thread.thread_id AND ${owed}
    )
    OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_subagents AS subagent
      WHERE subagent.child_thread_id = thread.thread_id AND ${owed}
    )
    OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runtime_requests AS request
      WHERE request.thread_id = thread.thread_id
        AND request.status NOT IN ('resolved', 'cancelled', 'expired')
    )
    OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_provider_threads AS conversation
      WHERE conversation.thread_id = thread.thread_id
        AND CASE WHEN json_valid(conversation.payload_json)
          THEN json_array_length(conversation.payload_json, '$.pendingBackgroundTasks') > 0
          ELSE 1 END
    )
  )`;

  /** The step without its long output, or undefined when it has to stay as it is. */
  const withoutLongOutput = (payload: string): string | undefined => {
    const item = Option.getOrUndefined(decodeItem(payload));
    if (item?.type !== "command_execution" && item?.type !== "dynamic_tool") return undefined;
    if (item.output === undefined) return undefined;
    if (item.type === "command_execution") {
      if (
        item.output.length < MIN_EXPIRED_ITEM_BYTES ||
        holdsPictureOrFailure(item.output) ||
        commandIndicatesFailure(item)
      ) {
        return undefined;
      }
    } else {
      const output = JSON.stringify(item.output) ?? "";
      if (
        output.length < MIN_EXPIRED_ITEM_BYTES ||
        holdsPictureOrFailure(output) ||
        Predicate.hasProperty(item.output, MCP_APP_OUTPUT_KEY) ||
        toolOutputImages(item.output).length > 0 ||
        compactDynamicToolOutput(item.output, item.toolName)?.isError === true
      ) {
        return undefined;
      }
    }
    const expired = expireToolItemOutput(item);
    return encodeItem(
      expired.type === "command_execution"
        ? { ...expired, input: item.input as typeof expired.input }
        : { ...expired, input: item.input },
    );
  };

  /**
   * This fork's narrower rule: an idle thread keeps every step, its input and how it ended, and
   * loses only long output that nobody waits for and that reports no failure, and only if the
   * SHA-256 of the stored step is among `backedUp`. Runs while `keepGoing` holds.
   */
  const expireIdleOutput = Effect.fnUntraced(function* (
    now: DateTime.Utc,
    betweenPages: Effect.Effect<void>,
    keepGoing: Effect.Effect<boolean>,
    backedUp: ReadonlySet<string>,
  ) {
    const idleSince = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
    // A captain can take over one of the user's own threads, which then counts as a subagent.
    const isAgents = sql`CASE WHEN json_valid(thread.payload_json)
      THEN json_type(thread.payload_json, '$.takenOver') IS NOT 'object'
        AND (json_extract(thread.payload_json, '$.lineage.relationshipToParent') = 'subagent'
          OR (json_type(thread.payload_json, '$.delegatedFrom') = 'object'
            AND json_extract(thread.payload_json, '$.delegatedFrom.takenOver') IS NOT 1)) END`;
    let expired = 0;
    for (let cursor = 0; ;) {
      const threads = yield* sql<{
        readonly row_id: number;
        readonly thread_id: string;
        readonly updated_at: string;
        readonly idle: number;
      }>`
        SELECT thread.rowid AS row_id, thread.thread_id, thread.updated_at,
          thread.deleted_at IS NULL
            AND thread.updated_at <= CASE WHEN ${isAgents}
              THEN ${idleSince(SUBAGENT_IDLE_DAYS)} ELSE ${idleSince(THREAD_IDLE_DAYS)}
            END
            AND NOT ${protectedThread} AND NOT ${working} AND NOT ${waits}
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_metadata
              WHERE projection_name = ${idleOutputMark("")} || thread.thread_id
                AND updated_at = thread.updated_at
            ) AS idle
        FROM orchestration_v2_projection_threads AS thread
        WHERE thread.rowid > ${cursor}
        ORDER BY thread.rowid LIMIT ${THREAD_PAGE_SIZE}
      `.pipe(NodeSqliteClient.readOnly);
      yield* betweenPages;
      for (const thread of threads) {
        if (thread.idle !== 1) continue;
        // Without a backup of everything, the thread is looked at again with the next list.
        let complete = true;
        // Two steps can share an ordinal.
        for (let after = { ordinal: -1, turn_item_id: "" }; ;) {
          if (!(yield* keepGoing)) return expired;
          const rows = yield* sql<{
            readonly row_id: number;
            readonly ordinal: number;
            readonly turn_item_id: string;
            readonly payload_json: string;
          }>`
            SELECT rowid AS row_id, ordinal, turn_item_id, payload_json
            FROM orchestration_v2_projection_turn_items
              INDEXED BY orchestration_v2_projection_turn_items_window_ordinal_idx
            WHERE thread_id = ${thread.thread_id}
              AND (ordinal, turn_item_id) > (${after.ordinal}, ${after.turn_item_id})
              AND inline_work_output >= 0
              AND type IN ('command_execution', 'dynamic_tool')
              AND octet_length(payload_json) > ${MIN_EXPIRED_ITEM_BYTES} AND ${unread}
            ORDER BY ordinal, turn_item_id LIMIT ${OUTPUT_PAGE_SIZE}
          `.pipe(NodeSqliteClient.readOnly);
          const shorter = rows.flatMap((row) => {
            const payload = withoutLongOutput(row.payload_json);
            if (payload === undefined || payload.length >= row.payload_json.length) return [];
            if (!backedUp.has(NodeCrypto.hash("sha256", row.payload_json))) {
              complete = false;
              return [];
            }
            return [{ ...row, payload }];
          });
          const done = rows.length < OUTPUT_PAGE_SIZE;
          after = rows.at(-1) ?? after;
          if (shorter.length > 0 || (done && complete)) {
            const written = yield* sql.withTransaction(
              Effect.gen(function* () {
                // The thread may have woken, been forked or begun to wait since it was read.
                const [still] = yield* sql<{ readonly idle: number }>`
                  SELECT 1 AS idle FROM orchestration_v2_projection_threads AS thread
                  WHERE thread.thread_id = ${thread.thread_id}
                    AND thread.updated_at = ${thread.updated_at} AND thread.deleted_at IS NULL
                    AND NOT ${protectedThread} AND NOT ${working} AND NOT ${waits}
                `;
                if (still === undefined) return undefined;
                let count = 0;
                for (const row of shorter) {
                  const changed = yield* sql`
                    UPDATE orchestration_v2_projection_turn_items
                    SET payload_json = ${row.payload}
                    WHERE rowid = ${row.row_id} AND thread_id = ${thread.thread_id}
                      AND payload_json = ${row.payload_json}
                    RETURNING 1
                  `;
                  count += changed.length;
                  // The step changed since it was read.
                  if (changed.length === 0) complete = false;
                }
                if (done && complete) {
                  yield* sql`
                    INSERT INTO orchestration_v2_projection_metadata (
                      projection_name, schema_version, last_sequence, updated_at
                    ) VALUES (
                      ${idleOutputMark(thread.thread_id)},
                      ${ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION}, 0, ${thread.updated_at}
                    )
                    ON CONFLICT (projection_name) DO UPDATE SET updated_at = excluded.updated_at
                  `;
                }
                return count;
              }),
            );
            if (written === undefined) break;
            expired += written;
          }
          yield* Effect.yieldNow;
          yield* betweenPages;
          if (done) break;
        }
      }
      const last = threads.at(-1);
      if (last === undefined || threads.length < THREAD_PAGE_SIZE) return expired;
      cursor = last.row_id;
    }
  });

  /**
   * `withStepNodes` in ProjectionStore rebuilds a run's finished steps as direct children of the
   * last attempt's root. Wait until the run is over because a steer can still start another attempt.
   */
  const deleteStepNodes = Effect.fnUntraced(function* (betweenPages: Effect.Effect<void>) {
    const rebuilt = sql`
      node.kind IN ('tool_call', 'assistant_message', 'reasoning')
      AND node.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items AS item
          INDEXED BY orchestration_v2_projection_turn_items_node_ordinal_idx
        WHERE item.node_id = node.node_id AND item.run_id IS node.run_id
          AND item.status = node.status
          AND item.type IN ${sql.in(STEP_NODE_ITEM_TYPES)}
      )
      AND (node.run_id IS NULL OR (
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS run
          WHERE run.run_id = node.run_id
            AND run.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
        )
        AND node.parent_node_id = node.root_node_id
        AND node.root_node_id = (
          SELECT root_node_id FROM orchestration_v2_projection_run_attempts AS attempt
          WHERE attempt.run_id = node.run_id
          ORDER BY attempt.attempt_ordinal DESC LIMIT 1
        )
      ))`;
    let deleted = 0;
    for (let cursor = Number.MAX_SAFE_INTEGER; ;) {
      const nodes = yield* sql<{
        readonly row_id: number;
        readonly node_id: string;
        readonly rebuilt: number;
      }>`
        SELECT node.rowid AS row_id, node.node_id, ${rebuilt} AS rebuilt
        FROM orchestration_v2_projection_nodes AS node
        WHERE node.rowid < ${cursor}
        ORDER BY node.rowid DESC LIMIT ${NODE_PAGE_SIZE}
      `.pipe(NodeSqliteClient.readOnly);
      const nodeIds = nodes.filter((node) => node.rebuilt === 1).map((node) => node.node_id);
      yield* Effect.yieldNow;
      if (nodeIds.length > 0) {
        // Other writes ran since the read, and a new node can hold a deleted one's rowid.
        const rows = yield* sql`
          DELETE FROM orchestration_v2_projection_nodes AS node
          WHERE node.node_id IN ${sql.in(nodeIds)} AND ${rebuilt}
          RETURNING 1
        `;
        deleted += rows.length;
        yield* Effect.yieldNow;
      }
      yield* betweenPages;
      const last = nodes.at(-1);
      if (last === undefined || nodes.length < NODE_PAGE_SIZE) return deleted;
      cursor = last.row_id;
    }
  });

  return { deleteIdleSteps, expireCompactedOutput, expireIdleOutput, deleteStepNodes };
};
