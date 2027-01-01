import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import type { OrchestratorMcpTarget } from "@t3tools/contracts/orchestratorMcp";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

/** Agent-created DeepSeek work uses the fast OpenCode Go route. Interface selections are untouched. */
export const AGENT_DEEPSEEK_MODEL = "opencode-go/deepseek-v4.1-flash-fast";
/** The same model at normal speed: past the Go plan, Fast costs the prepaid balance five times as much. */
export const AGENT_DEEPSEEK_BALANCE_MODEL = "opencode-go/deepseek-v4.1-flash";

/** What an agent reads about the DeepSeek model its request became. */
export const agentDeepSeekAdjustment = (model: string | null | undefined) =>
  model === AGENT_DEEPSEEK_MODEL
    ? `Agent DeepSeek requests use ${model}.`
    : model === AGENT_DEEPSEEK_BALANCE_MODEL
      ? `Agent DeepSeek requests use ${model} while no room in the Go plan is known. Fast returns by itself.`
      : undefined;

export const isAgentDeepSeekRequest = (model: string | undefined) =>
  model !== undefined && /deepseek/i.test(model);

/** The two models that agents' DeepSeek requests become. */
export const isAgentDeepSeekModel = (model: string) =>
  model === AGENT_DEEPSEEK_MODEL || model === AGENT_DEEPSEEK_BALANCE_MODEL;

const openCodeProvider = (
  providers: ReadonlyArray<ServerProvider>,
  requestedInstanceId: string | undefined,
) => {
  const openCode = providers.filter((provider) => provider.driver === "opencode");
  const requested = openCode.find((provider) => provider.instanceId === requestedInstanceId);
  return requested ?? openCode.find((provider) => provider.enabled) ?? openCode[0];
};

const PLAN_READING_MAX_AGE_MS = 5 * 60_000;

const hasFreshPlanReading = ({ usageLimits }: ServerProvider, now: number) =>
  usageLimits?.windows.some(({ id }) => id.startsWith("go_")) === true &&
  now - Date.parse(usageLimits.checkedAt) < PLAN_READING_MAX_AGE_MS;

/** Fast while a fresh reading shows room in the Go plan, else normal speed unless OpenCode lacks it. */
const agentDeepSeekModel = (provider: ServerProvider, now: number) => {
  const planHasRoom =
    hasFreshPlanReading(provider, now) &&
    exhaustedUsageWindow(provider, now, AGENT_DEEPSEEK_MODEL) === undefined;
  const lists = (model: string) => provider.models?.some(({ slug }) => slug === model) === true;
  return planHasRoom || (lists(AGENT_DEEPSEEK_MODEL) && !lists(AGENT_DEEPSEEK_BALANCE_MODEL))
    ? AGENT_DEEPSEEK_MODEL
    : AGENT_DEEPSEEK_BALANCE_MODEL;
};

/**
 * The providers to choose an agent's model from. OpenCode's plan is read again for a DeepSeek
 * request: on its own the reading is renewed only while an OpenCode server runs, and is missing
 * after a restart.
 */
export const providersForAgentModel = Effect.fn("providersForAgentModel")(function* (
  registry: {
    readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
    readonly refreshUsageLimits: (instanceId?: ProviderInstanceId) => Effect.Effect<void>;
  },
  request: { readonly model?: string | undefined; readonly instanceId?: string | undefined },
) {
  const providers = yield* registry.getProviders;
  if (!isAgentDeepSeekRequest(request.model)) return providers;
  const provider = openCodeProvider(providers, request.instanceId);
  if (provider === undefined) return providers;
  if (hasFreshPlanReading(provider, yield* Clock.currentTimeMillis)) return providers;
  yield* registry
    .refreshUsageLimits(provider.instanceId)
    .pipe(Effect.timeoutOption("10 seconds"), Effect.asVoid);
  return yield* registry.getProviders;
});

export const normalizeAgentDeepSeekSelection = (
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
  now: number,
): ModelSelection => {
  if (!isAgentDeepSeekRequest(selection.model)) return selection;
  const provider = openCodeProvider(providers, selection.instanceId);
  return provider === undefined
    ? selection
    : {
        ...selection,
        instanceId: provider.instanceId,
        model: agentDeepSeekModel(provider, now),
      };
};

export const normalizeAgentDeepSeekTarget = (
  target: OrchestratorMcpTarget | undefined,
  providers: ReadonlyArray<ServerProvider>,
  now: number,
): OrchestratorMcpTarget | undefined => {
  if (target === undefined || !isAgentDeepSeekRequest(target.model)) return target;
  const provider = openCodeProvider(providers, target?.providerInstanceId);
  if (provider === undefined) return target;
  return {
    ...(target.options === undefined ? {} : { options: target.options }),
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    ...(target.projectId === undefined ? {} : { projectId: target.projectId }),
    providerInstanceId: provider.instanceId,
    model: agentDeepSeekModel(provider, now),
  };
};

/** A target that would inherit the agent's own DeepSeek model names it, so that its speed is chosen anew. */
export const withInheritedDeepSeek = (
  target: OrchestratorMcpTarget | undefined,
  own: ModelSelection,
): OrchestratorMcpTarget | undefined =>
  isAgentDeepSeekModel(own.model) &&
  target?.model === undefined &&
  (target?.providerInstanceId ?? own.instanceId) === own.instanceId &&
  (target?.driverKind ?? "opencode") === "opencode"
    ? { ...target, providerInstanceId: own.instanceId, model: own.model }
    : target;

const STAND_INS = [
  { driver: "codex", model: "gpt-6.3-astra" },
  { driver: "claudeAgent", model: "claude-opus-5-6" },
  { driver: "antigravity", model: "gemini-4-neon" },
];

export const strongestModel = (driver: string | undefined) =>
  STAND_INS.find((standIn) => standIn.driver === driver)?.model;

/** Who asks for a task, and whether it is a review. */
export interface TaskCaller {
  readonly model: string;
  readonly review: boolean;
}

const modelFamily = (model: string) => /(?:^|\/)(claude|gpt|gemini)-/.exec(model)?.[1] ?? model;

/** Whose work the caller may hand in: a relay may let another family answer once Codex is used up. */
const authorFamilies = (callerModel: string, noRoom: ReadonlySet<string>) =>
  modelFamily(callerModel) === "gpt" && relaySaysUsedUp(noRoom, "codex", callerModel)
    ? ["gpt", "claude"]
    : [modelFamily(callerModel)];

/** A review by another family than the caller's name says, which may have written the change after all. */
export const reviewsOwnWork = (model: string, caller: TaskCaller, noRoom: ReadonlySet<string>) =>
  caller.review &&
  modelFamily(model) !== modelFamily(caller.model) &&
  authorFamilies(caller.model, noRoom).includes(modelFamily(model));

/**
 * Who takes over from a used-up model, best first, and a lighter model for DeepSeek's lighter work.
 * Nobody moves to OpenCode, whose prepaid balance pays for whatever its plan doesn't. A review never
 * moves to a family that may have written the change.
 */
export function usedUpStandIns(model: string, caller: TaskCaller, noRoom: ReadonlySet<string>) {
  if (caller.review) {
    const asked = modelFamily(model);
    const ruledOut = [asked, ...authorFamilies(caller.model, noRoom)];
    // Who asks its own family has another one's change, most likely the other of these two.
    if (asked === modelFamily(caller.model) && (asked === "gpt" || asked === "claude"))
      ruledOut.push("gpt", "claude");
    return STAND_INS.filter((standIn) => !ruledOut.includes(modelFamily(standIn.model)));
  }
  return (
    isAgentDeepSeekRequest(model)
      ? [{ driver: "claudeAgent", model: "claude-sonnet-5-6" }, ...STAND_INS.slice(0, 2)]
      : STAND_INS
  ).filter((standIn) => standIn.model !== model);
}

/** Why no work can start on a provider. Empty when it can. */
export function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) {
    constraints.push("No V2 provider adapter is registered.");
  }
  if (provider === undefined) return constraints;
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (!provider.enabled) {
    constraints.push("Provider instance is disabled.");
    // Disabled snapshots contain placeholders for installation, health, and auth.
    return constraints;
  }
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  return constraints;
}

type ModelChoice = Pick<ModelSelection, "instanceId" | "model">;

/** What is known about used-up plans at one moment. */
export interface UsedUpFacts {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
  /** Accounts and models that delegated work waits for, from `DelegateLaunches`. */
  readonly held: ReadonlyArray<readonly [ProviderInstanceId, string | null]>;
  /** OpenCode instances whose Go plan and balance both refused work. */
  readonly goRefusals: ReadonlySet<ProviderInstanceId> | undefined;
  /** Models, or whole providers by the relay's name, that `PlanRoom` reports as used up. */
  readonly noRoom: ReadonlySet<string>;
}

/** How the relay names a whole provider. */
const PLAN_NAMES: Partial<Record<string, string>> = { claudeAgent: "claude", codex: "codex" };

export const relaySaysUsedUp = (
  noRoom: ReadonlySet<string>,
  driver: string | undefined,
  model: string,
) => noRoom.has(model) || noRoom.has(PLAN_NAMES[driver ?? ""] ?? "");

export function isUsedUp({ instanceId, model }: ModelChoice, facts: UsedUpFacts) {
  const provider = facts.providers.find((candidate) => candidate.instanceId === instanceId);
  if (relaySaysUsedUp(facts.noRoom, provider?.driver, model)) return true;
  if (facts.held.some(([id, slug]) => id === instanceId && (slug === null || slug === model)))
    return true;
  if (facts.goRefusals && model.startsWith("opencode-go/")) return facts.goRefusals.has(instanceId);
  return exhaustedUsageWindow(provider, facts.now, model) !== undefined;
}

/** Sonnet does small, clear work as well at medium as at high, and sooner. Others get the usual effort. */
const standInOptions = ({ slug, capabilities }: ServerProvider["models"][number]) =>
  slug === "claude-sonnet-5-6" &&
  capabilities?.optionDescriptors?.some(
    (option) =>
      option.id === "effort" &&
      option.type === "select" &&
      option.options.some(({ id }) => id === "medium"),
  )
    ? { options: [{ id: "effort", value: "medium" }] }
    : {};

/** The usable models with room that can take over from a used-up one, best first. */
export const standInsWithRoom = (
  model: string,
  caller: TaskCaller,
  facts: UsedUpFacts,
): ReadonlyArray<ModelSelection> =>
  usedUpStandIns(model, caller, facts.noRoom).flatMap((standIn) =>
    facts.providers
      .filter(
        (provider) =>
          provider.driver === standIn.driver && providerConstraints(provider, true).length === 0,
      )
      .flatMap(({ instanceId, models }) =>
        models
          .filter(({ slug }) => slug === standIn.model)
          .map((model) => ({ instanceId, model: model.slug, ...standInOptions(model) })),
      )
      .filter((choice) => !isUsedUp(choice, facts)),
  );

export const usedUpNote = (model: string, standsInFor: string | undefined, review: boolean) =>
  standsInFor === undefined
    ? ""
    : `\n\n[T3 Code: ${standsInFor} ${review ? "is used up or may have written this change itself" : "is used up until its limit resets"}, so you, ${model}, do this instead. Say in the first line of your report which model you are and for which one you stand in.]`;
