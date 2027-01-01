import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";

import type { MessageOpening } from "../messageOpenings.ts";
import { persistQuery } from "./queryPersistence.ts";

/** Messages near each other share most of what came before them, so each row is kept once. */
const KeptOpenings = Schema.Struct({
  rows: Schema.Array(OrchestrationV2ProjectedTurnItem),
  openings: Schema.Array(
    Schema.Struct({ messageId: Schema.String, rows: Schema.Array(Schema.Number) }),
  ),
});
type KeptOpenings = typeof KeptOpenings.Type;

export const keptOpenings = persistQuery(KeptOpenings);

export const keptOpeningsKey = (threadId: ThreadId) => `message-openings:2:${threadId}`;

type Openings = ReadonlyArray<readonly [messageId: string, opening: MessageOpening]>;

export function packOpenings(openings: Openings): KeptOpenings {
  const rows: OrchestrationV2ProjectedTurnItem[] = [];
  const indexes = new Map<string, number>();
  const indexOf = (row: OrchestrationV2ProjectedTurnItem) => {
    const known = indexes.get(row.sourceItemId);
    if (known !== undefined) return known;
    indexes.set(row.sourceItemId, rows.length);
    return rows.push(row) - 1;
  };
  return {
    openings: openings.map(([messageId, opening]) => ({
      messageId,
      rows: opening.rows.map(indexOf),
    })),
    rows,
  };
}

export const unpackOpenings = ({ rows, openings }: KeptOpenings): Openings =>
  openings.map(({ messageId, rows: indexes }) => [
    messageId,
    { rows: indexes.flatMap((index) => rows[index] ?? []) },
  ]);
