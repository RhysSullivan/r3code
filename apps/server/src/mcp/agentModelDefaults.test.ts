import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import {
  AGENT_DEEPSEEK_BALANCE_MODEL,
  AGENT_DEEPSEEK_MODEL,
  normalizeAgentDeepSeekSelection,
  normalizeAgentDeepSeekTarget,
  providersForAgentModel,
  withInheritedDeepSeek,
} from "./agentModelDefaults.ts";

const NOW = Date.parse("2026-12-31T08:00:00.000Z");
const claude = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: "claudeAgent",
} as unknown as ServerProvider;

/** OpenCode with this much of its week used, or with no reading of its plan. */
const opencode = (
  weekUsed?: number,
  options: { readonly checkedAt?: string; readonly resetsAt?: string } = {},
) =>
  ({
    instanceId: ProviderInstanceId.make("opencode"),
    driver: "opencode",
    models: [{ slug: AGENT_DEEPSEEK_MODEL }, { slug: AGENT_DEEPSEEK_BALANCE_MODEL }],
    ...(weekUsed === undefined
      ? {}
      : {
          usageLimits: {
            checkedAt: options.checkedAt ?? "2026-12-31T07:59:00.000Z",
            windows: [
              { id: "go_rolling", kind: "session", label: "Session", usedPercent: 3 },
              {
                id: "go_weekly",
                kind: "weekly",
                label: "Week",
                usedPercent: weekUsed,
                resetsAt: options.resetsAt ?? "2027-01-04T00:00:00.000Z",
              },
            ],
          },
        }),
  }) as unknown as ServerProvider;

const asked = { instanceId: claude.instanceId, model: "deepseek-v4-pro" };
const gets = (provider: ServerProvider) =>
  normalizeAgentDeepSeekSelection(asked, [claude, provider], NOW).model;

it("gives agents the fast DeepSeek while the plan pays, and normal speed from the balance", () => {
  expect(gets(opencode(86))).toBe(AGENT_DEEPSEEK_MODEL);
  expect(gets(opencode(100))).toBe(AGENT_DEEPSEEK_BALANCE_MODEL);
  // Fast returns by itself with the plan's next week.
  expect(gets(opencode(100, { resetsAt: "2026-12-31T07:59:59.000Z" }))).toBe(AGENT_DEEPSEEK_MODEL);
  // Fast costs the balance five times as much, so it needs a plan known to have room.
  expect(gets(opencode())).toBe(AGENT_DEEPSEEK_BALANCE_MODEL);
  // An old reading proves nothing: the plan may have run out since.
  expect(gets(opencode(86, { checkedAt: "2026-12-31T07:55:00.000Z" }))).toBe(
    AGENT_DEEPSEEK_BALANCE_MODEL,
  );
  // Right after a restart OpenCode lists no models yet.
  expect(gets({ ...opencode(), models: [] })).toBe(AGENT_DEEPSEEK_BALANCE_MODEL);
  const fastOnly = opencode(100).models.slice(0, 1);
  expect(gets({ ...opencode(100), models: fastOnly })).toBe(AGENT_DEEPSEEK_MODEL);
});

it("sends every agent DeepSeek request to OpenCode and leaves other models alone", () => {
  expect(normalizeAgentDeepSeekSelection(asked, [claude, opencode(0)], NOW)).toEqual({
    instanceId: "opencode",
    model: AGENT_DEEPSEEK_MODEL,
  });
  const sonnet = { instanceId: claude.instanceId, model: "claude-sonnet" };
  expect(normalizeAgentDeepSeekSelection(sonnet, [claude, opencode(0)], NOW)).toEqual(sonnet);
  expect(
    normalizeAgentDeepSeekTarget(
      { driverKind: ProviderDriverKind.make("pi"), model: "deepseek-v4-pro" },
      [claude, opencode(100)],
      NOW,
    ),
  ).toEqual({ providerInstanceId: "opencode", model: AGENT_DEEPSEEK_BALANCE_MODEL });
});

it("chooses the speed anew when a DeepSeek agent's own model is inherited", () => {
  const own = { instanceId: ProviderInstanceId.make("opencode"), model: AGENT_DEEPSEEK_MODEL };
  const inherits = (...args: Parameters<typeof withInheritedDeepSeek>) =>
    normalizeAgentDeepSeekTarget(withInheritedDeepSeek(...args), [claude, opencode(100)], NOW);
  const normalSpeed = { providerInstanceId: "opencode", model: AGENT_DEEPSEEK_BALANCE_MODEL };
  expect(inherits(undefined, own)).toEqual(normalSpeed);
  expect(inherits({ driverKind: ProviderDriverKind.make("opencode") }, own)).toEqual(normalSpeed);
  const toClaude = { providerInstanceId: claude.instanceId };
  expect(inherits(toClaude, own)).toEqual(toClaude);
  expect(inherits({ model: "claude-sonnet" }, own)).toEqual({ model: "claude-sonnet" });
  expect(inherits(undefined, { ...own, model: "claude-sonnet" })).toBeUndefined();
});

it.effect("keeps to normal speed when the plan cannot be read again", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const old = opencode(86, { checkedAt: "2026-12-31T06:00:00.000Z" });
    const providers = yield* providersForAgentModel(
      { getProviders: Effect.succeed([claude, old]), refreshUsageLimits: () => Effect.void },
      { model: "deepseek" },
    );
    expect(normalizeAgentDeepSeekSelection(asked, providers, NOW).model).toBe(
      AGENT_DEEPSEEK_BALANCE_MODEL,
    );
  }),
);

it.effect("reads the plan again only for DeepSeek, when its reading is missing or old", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const reads = Effect.fnUntraced(function* (provider: ServerProvider, model: string) {
      let count = 0;
      let current = provider;
      const registry = {
        getProviders: Effect.sync(() => [claude, current]),
        refreshUsageLimits: () =>
          Effect.sync(() => {
            count += 1;
            current = opencode(100);
          }),
      };
      const providers = yield* providersForAgentModel(registry, { model });
      return [count, normalizeAgentDeepSeekSelection(asked, providers, NOW).model];
    });
    const old = opencode(86, { checkedAt: "2026-12-31T07:00:00.000Z" });
    expect(yield* reads(opencode(86), "deepseek")).toEqual([0, AGENT_DEEPSEEK_MODEL]);
    expect(yield* reads(old, "deepseek")).toEqual([1, AGENT_DEEPSEEK_BALANCE_MODEL]);
    expect(yield* reads(opencode(), "deepseek")).toEqual([1, AGENT_DEEPSEEK_BALANCE_MODEL]);
    expect(yield* reads(old, "claude-opus-5-6")).toEqual([0, AGENT_DEEPSEEK_BALANCE_MODEL]);
  }),
);
