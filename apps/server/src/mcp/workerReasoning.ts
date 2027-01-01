import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_VARIANT_CHOICE_ID } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { TopicProjectStore } from "../topicProjects/TopicProjectStore.ts";

export const REASONING_OPTION_IDS: ReadonlySet<string> = new Set([
  "effort",
  "reasoningEffort",
  "thought_level",
]);
// OpenCode's variants name efforts too. Only a captain's or project chat's workers are raised there.
const WORKER_REASONING_OPTION_IDS: ReadonlySet<string> = new Set([
  ...REASONING_OPTION_IDS,
  "variant",
]);
const BELOW_HIGH_REASONING: ReadonlySet<unknown> = new Set(["none", "minimal", "low", "medium"]);

export const advertisedModel = (provider: ServerProvider, model: string) =>
  provider.models.find((candidate) => candidate.slug === model) ??
  provider.models.find((candidate) =>
    candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
  );

const offersHigh = (descriptor: ProviderOptionDescriptor) =>
  descriptor.type === "select" && descriptor.options.some((choice) => choice.id === "high");

/** Whether the model would think below high on its own, or does not say. */
function defaultsBelowHigh(descriptor: ProviderOptionDescriptor) {
  if (descriptor.type !== "select") return false;
  const { currentValue, options } = descriptor;
  const level =
    currentValue === undefined || currentValue === DEFAULT_VARIANT_CHOICE_ID
      ? options.find((choice) => choice.isDefault)?.id
      : currentValue;
  return level === undefined || BELOW_HIGH_REASONING.has(level);
}

/**
 * Work an agent starts without naming an effort runs at high when its model would default lower, so
 * the child is not silently downgraded. The level is written into the selection for the run to show.
 */
export function withHighUnsetReasoning(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
  { forWorker = false }: { readonly forWorker?: boolean } = {},
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const ids = forWorker ? WORKER_REASONING_OPTION_IDS : REASONING_OPTION_IDS;
  const reasoning = descriptors?.find((descriptor) => ids.has(descriptor.id));
  return reasoning === undefined ||
    options?.some((option) => option.id === reasoning.id) === true ||
    !offersHigh(reasoning) ||
    !defaultsBelowHigh(reasoning)
    ? options
    : [...(options ?? []), { id: reasoning.id, value: "high" }];
}

/**
 * The options a worker takes from the thread that starts it on the same model. A captain can run low
 * because it only coordinates, and its workers do the work, so they get at least high. Pass only
 * inherited options: a level someone named for the worker stands, whatever it is. No `descriptors`
 * means the model is not listed here, which says nothing about its levels.
 */
export function workerOptions(
  inherited: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const raised = inherited?.map((option) => {
    if (!WORKER_REASONING_OPTION_IDS.has(option.id)) return option;
    const descriptor = descriptors?.find((candidate) => candidate.id === option.id);
    if (descriptors !== undefined && descriptor === undefined) return option;
    const below =
      option.value === DEFAULT_VARIANT_CHOICE_ID
        ? descriptor !== undefined && defaultsBelowHigh(descriptor)
        : BELOW_HIGH_REASONING.has(option.value);
    return below && (descriptor === undefined || offersHigh(descriptor))
      ? { ...option, value: "high" }
      : option;
  });
  return withHighUnsetReasoning(raised, descriptors, { forWorker: true });
}

/** Whether threads this one starts take `workerOptions`: it is a captain, or a project's own chat. */
export const startsWorkers = Effect.fn("WorkerReasoning.startsWorkers")(function* (
  store: Pick<TopicProjectStore["Service"], "findProjectForThread">,
  thread: Pick<OrchestrationV2AppThread, "id" | "captain">,
) {
  if (thread.captain != null) return true;
  return yield* store.findProjectForThread(thread.id).pipe(
    Effect.map(Option.isSome),
    // Unreadable project files must not stop a thread from starting.
    Effect.catch((cause) =>
      Effect.logWarning("Could not tell whether this thread belongs to a project", {
        threadId: thread.id,
        cause,
      }).pipe(Effect.as(false)),
    ),
  );
});

/** The model and options a thread started by this one gets when the request names neither. */
export const workerSelection = Effect.fn("WorkerReasoning.workerSelection")(function* (
  store: Parameters<typeof startsWorkers>[0],
  thread: Pick<OrchestrationV2AppThread, "id" | "captain" | "modelSelection">,
  providers: ReadonlyArray<ServerProvider>,
): Effect.fn.Return<ModelSelection> {
  const { modelSelection } = thread;
  if (!(yield* startsWorkers(store, thread))) return modelSelection;
  const provider = providers.find(({ instanceId }) => instanceId === modelSelection.instanceId);
  const model = provider && advertisedModel(provider, modelSelection.model);
  const options = workerOptions(
    modelSelection.options,
    model && (model.capabilities?.optionDescriptors ?? []),
  );
  return options === undefined ? modelSelection : { ...modelSelection, options };
});
