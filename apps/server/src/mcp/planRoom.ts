import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type {
  OrchestratorMcpModelOption,
  OrchestratorMcpProviderCapability,
  OrchestratorMcpTarget,
} from "@t3tools/contracts/orchestratorMcp";
import { isMachineLocalUrlHost } from "@t3tools/shared/hostClassification";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  relaySaysUsedUp,
  reviewsOwnWork,
  type TaskCaller,
  usedUpStandIns,
} from "./agentModelDefaults.ts";
import { REASONING_OPTION_IDS } from "./workerReasoning.ts";

const Answer = Schema.Struct({ usedUp: Schema.Array(Schema.String) });
const NOTHING: ReadonlySet<string> = new Set();

const ask = Effect.gen(function* () {
  const url = yield* Config.option(Config.String("T3CODE_PLAN_ROOM_URL"));
  if (Option.isNone(url)) return NOTHING;
  const http = yield* HttpClient.HttpClient;
  const { usedUp } = yield* http
    .get(url.value)
    .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Answer)));
  return new Set(usedUp);
}).pipe(
  Effect.timeout("1 second"),
  Effect.orElseSucceed(() => NOTHING),
  Effect.provide(FetchHttpClient.layer),
);

/**
 * What a relay in front of the model providers knows to be used up: single models, or "claude" and
 * "codex" for all of them. The relay lets a chat wait instead of failing it, so no error ever says so here.
 * "codex" also counts as used up while the relay lets another model answer in its place.
 * Without `T3CODE_PLAN_ROOM_URL`, or without a quick answer, everything counts as having room.
 */
export const PlanRoom = Context.Reference<Effect.Effect<ReadonlySet<string>>>(
  "t3/mcp/planRoom/PlanRoom",
  { defaultValue: () => ask },
);

/** The origin of a proxy's address, if that names the same proxy on every machine. */
export const sharedOrigin = (endpoint: string | undefined) => {
  const url = endpoint === undefined ? null : URL.parse(endpoint);
  return url !== null && /^https?:$/.test(url.protocol) && !isMachineLocalUrlHost(url.hostname)
    ? url.origin
    : undefined;
};

/**
 * The proxy behind that relay, as linked machines reach it. What the relay says holds for an instance
 * there only if that one uses the same proxy: any other may have a login and plans of its own.
 */
export const PlanRoomProxy = Context.Reference<Effect.Effect<string | undefined>>(
  "t3/mcp/planRoom/PlanRoomProxy",
  {
    defaultValue: () =>
      Config.option(Config.String("T3CODE_PLAN_ROOM_PROXY")).pipe(
        Effect.map((address) => sharedOrigin(Option.getOrUndefined(address))),
        Effect.orElseSucceed(() => undefined),
      ),
  },
);

/**
 * The options a caller named, for the model that takes over: a reasoning level keeps its value under
 * that model's own name for it, and a speed it lacks is left out. Null if anything else cannot be
 * kept. An empty list still clears.
 */
function carriedOptions(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  offered: ReadonlyArray<OrchestratorMcpModelOption> = [],
) {
  const needed = options?.filter(
    ({ id, value }) =>
      id !== "serviceTier" ||
      offered.some((candidate) => candidate.id === id && candidate.values.includes(value)),
  );
  // With only its speed named, the rest was left to the settings there, which an empty list clears.
  if (needed?.length === 0 && options?.length !== 0) return undefined;
  const carried = needed?.flatMap(({ id, value }) => {
    const option =
      offered.find((candidate) => candidate.id === id) ??
      (REASONING_OPTION_IDS.has(id)
        ? offered.find((candidate) => REASONING_OPTION_IDS.has(candidate.id))
        : undefined);
    return option?.values.includes(value) ? [{ id: option.id, value }] : [];
  });
  return carried?.length === needed?.length ? carried : null;
}

/** One that lists no models, as while it starts, takes any. */
const mayOffer = ({ models }: OrchestratorMcpProviderCapability, model: string) =>
  models.length === 0 || models.some(({ id }) => id === model);

/**
 * What a task gets on a linked machine: what was asked for, a stand-in there, or "used up" when
 * nothing there can take over. Only what the relay says counts, and only for instances that use its proxy.
 */
export function roomThere(input: {
  readonly noRoom: ReadonlySet<string>;
  readonly proxy: string;
  readonly providers: ReadonlyArray<OrchestratorMcpProviderCapability>;
  readonly asked: Pick<OrchestratorMcpTarget, "driverKind" | "options"> & {
    readonly providerInstanceId: string;
    /** Whether the caller named that instance, which its driver then has to match. */
    readonly instanceNamed: boolean;
    readonly model: string;
  };
  readonly caller: TaskCaller;
}) {
  const { asked, noRoom } = input;
  const runnable = input.providers.filter(({ canRunChildTask }) => canRunChildTask);
  const named = runnable.find((there) => there.providerInstanceId === asked.providerInstanceId);
  const provider =
    asked.driverKind === undefined || named?.driverKind === asked.driverKind
      ? named
      : asked.instanceNamed
        ? undefined
        : runnable.find(({ driverKind }) => driverKind === asked.driverKind);
  if (
    provider === undefined ||
    // An alias can name another model there, so only the id itself is a match.
    !mayOffer(provider, asked.model) ||
    !(
      (provider.endpoint === input.proxy &&
        relaySaysUsedUp(noRoom, provider.driverKind, asked.model)) ||
      // Who wrote the change here does not depend on whose plan pays there.
      reviewsOwnWork(asked.model, input.caller, noRoom)
    )
  ) {
    return "as asked";
  }
  for (const { driver, model } of usedUpStandIns(asked.model, input.caller, noRoom)) {
    if (relaySaysUsedUp(noRoom, driver, model)) continue;
    for (const there of runnable) {
      if (there.driverKind !== driver || there.endpoint !== input.proxy) continue;
      const offered = there.models.find(({ id }) => id === model);
      const options = carriedOptions(asked.options, offered?.options);
      if (!mayOffer(there, model) || options === null) continue;
      return {
        providerInstanceId: there.providerInstanceId,
        model,
        ...(options === undefined ? {} : { options }),
      };
    }
  }
  return "used up";
}
