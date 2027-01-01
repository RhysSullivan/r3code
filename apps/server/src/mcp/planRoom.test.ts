import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { PlanRoom, PlanRoomProxy } from "./planRoom.ts";

const ask = (env: Record<string, string>, answer: () => Promise<Response>) =>
  Effect.flatten(PlanRoom).pipe(
    Effect.map((usedUp) => [...usedUp]),
    Effect.provideService(FetchHttpClient.Fetch, answer),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
const relay = { T3CODE_PLAN_ROOM_URL: "http://relay.test/relay-room" };

it.effect("names what the relay says is used up", () =>
  Effect.gen(function* () {
    const said = yield* ask(relay, async () => Response.json({ usedUp: ["claude-opus-5-6"] }));
    assert.deepEqual(said, ["claude-opus-5-6"]);
  }),
);

it.effect("counts everything as having room without a relay or a usable answer", () =>
  Effect.gen(function* () {
    const full = async () => Response.json({ usedUp: ["claude"] });
    assert.deepEqual(yield* ask({}, full), []);
    assert.deepEqual(yield* ask(relay, () => Promise.reject(new Error("refused"))), []);
    assert.deepEqual(yield* ask(relay, async () => new Response("<html>")), []);
  }),
);

it.effect("names the proxy behind the relay only by an address that other machines share", () =>
  Effect.gen(function* () {
    const proxy = (env: Record<string, string>) =>
      Effect.flatten(PlanRoomProxy).pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      );
    const set = (T3CODE_PLAN_ROOM_PROXY: string) => proxy({ T3CODE_PLAN_ROOM_PROXY });
    assert.equal(yield* set("https://proxy.test:8443/v1"), "https://proxy.test:8443");
    assert.isUndefined(yield* set("http://127.0.0.1:8443"));
    assert.isUndefined(yield* set("proxy.test:8443"));
    assert.isUndefined(yield* proxy({}));
  }),
);
