import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import * as ServerConfig from "../config.ts";
import { tellClearedWaits } from "./clearedWaits.ts";
import { applyCaptainChange } from "./responsibilities.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { addMessage, announce } from "./workDone.ts";

const captain = ThreadId.make("captain");
const at = "2026-12-29T10:00:00.000Z";
const layer = TopicProjectStore.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-cleared-waits-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect(
  "clears what waited for the user once, keeps it for the way back and tells the captain",
  () =>
    Effect.gen(function* () {
      const store = yield* TopicProjectStore.TopicProjectStore;
      const fs = yield* FileSystem.FileSystem;
      const { slug } = yield* store.create({ name: "Shop" });
      yield* store.update(slug, { coordinatorThreadId: captain });
      const add = (title: string, note: string) => ({
        title,
        note,
        status: "in_progress" as const,
        sources: [],
        handlers: [],
      });
      yield* store.changeResponsibilities(slug, (state) =>
        Effect.succeed([
          Result.getOrThrow(
            applyCaptainChange(
              state,
              {
                add: [
                  add("Pick a logo", "Waits for your choice."),
                  add("Pay the hosting", "Needs your card."),
                  add("Fix the login", "Under way."),
                ],
              },
              at,
            ),
          ).state,
          undefined,
        ] as const),
      );
      // A question about one of them stands in Notifications already.
      yield* store.changeWorkDone(slug, (state) => {
        const announced = announce(
          state,
          {
            threadId: captain,
            text: "Pay?",
            isInProgress: false,
            waits: true,
            responsibilities: ["r2"],
          },
          at,
        )!;
        const itemId = TurnItemId.make("asked");
        const next = addMessage(announced.state, announced.id, {
          itemId,
          runId: null,
          type: "news",
          at,
        });
        return Effect.succeed([next, undefined] as const);
      });
      const { directory } = (yield* store.records)[0]!;
      const file = `${directory}/responsibilities.json`;
      // As a server from before wrote it, for the first two entries.
      const kept = yield* fs.readFileString(file);
      const list = JSON.parse(kept) as { entries: Array<{ status: string }> };
      for (const entry of list.entries.slice(0, 2)) entry.status = "needs_you";
      const old = JSON.stringify(list);
      yield* fs.writeFileString(file, old);

      const sent: unknown[] = [];
      const tell = tellClearedWaits({
        dispatch: (command) =>
          Effect.sync(() => {
            sent.push(command);
            return undefined as never;
          }),
      });
      yield* tell;
      yield* tell;
      expect(sent).toHaveLength(1);
      const text = JSON.stringify(sent[0]);
      expect(text).toContain("Pick a logo");
      expect(text).toMatch(
        /Pay the hosting[^\n]*w1 asks them about it in their Notifications now/u,
      );
      expect(text).not.toContain("Fix the login");

      const state = yield* store.responsibilities(slug);
      expect(state.entries.map(({ status, note }) => [status, note])).toEqual([
        ["in_progress", "Waits for your choice."],
        ["in_progress", "Needs your card."],
        ["in_progress", "Under way."],
      ]);
      expect(state.cleared).toBeUndefined();
      // The check for work left lying does not name them again right away.
      expect(state.staleTold).toEqual(["r1", "r2"]);
      expect(yield* fs.readFileString(file)).not.toContain("needs_you");
      expect(yield* fs.readFileString(`${directory}/responsibilities.needs-you.json`)).toBe(old);
    }).pipe(Effect.provide(layer)),
);
