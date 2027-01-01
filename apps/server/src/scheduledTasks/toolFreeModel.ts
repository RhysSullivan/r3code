import { TextGenerationError } from "@t3tools/contracts/git";
import { isProviderAvailable, isProviderTextGenerationCapable } from "@t3tools/contracts/server";
import type {
  Request,
  ToolFreeOperation,
} from "@t3tools/provider-core/server/textGenerationOperations";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";

/** Whether this instance can answer with `model`, without tools, right now. */
export const answersWith = Effect.fn("toolFreeModel.answersWith")(function* (
  instance: ProviderInstance,
  model: string,
) {
  if (!instance.enabled || !instance.textGeneration.runToolFree) return false;
  const snapshot = yield* instance.snapshot.getSnapshot;
  const selected = snapshot.models.find((candidate) => candidate.slug === model);
  return (
    snapshot.enabled &&
    snapshot.installed &&
    snapshot.status !== "error" &&
    snapshot.auth.status !== "unauthenticated" &&
    isProviderAvailable(snapshot) &&
    isProviderTextGenerationCapable(snapshot) &&
    selected !== undefined &&
    selected.supportsTextGeneration !== false &&
    !exhaustedUsageWindow(snapshot, DateTime.toEpochMillis(yield* DateTime.now), model)
  );
});

const runProvider = Effect.fn("toolFreeModel.runProvider")(function* <S extends Schema.Top>(
  request: Request<S, ToolFreeOperation>,
) {
  const { operation } = request;
  const { instanceId, model } = request.modelSelection;
  const registry = yield* Effect.serviceOption(ProviderInstanceRegistry.ProviderInstanceRegistry);
  const instance = Option.isSome(registry)
    ? yield* registry.value.getInstance(instanceId)
    : undefined;
  if (!instance?.enabled || !instance.textGeneration.runToolFree) {
    return yield* new TextGenerationError({
      operation,
      detail: `Provider "${instanceId}" cannot answer without tools here. Claude and text generators can.`,
    });
  }
  if (!(yield* answersWith(instance, model))) {
    return yield* new TextGenerationError({
      operation,
      detail: `Model "${model}" of provider "${instanceId}" is unavailable.`,
    });
  }
  return yield* instance.textGeneration.runToolFree(request);
});

/** One answer from a model that has no tools, no session and no fallback model. */
export const runToolFree = Effect.fn("toolFreeModel.run")(function* <S extends Schema.Top>(
  request: Request<S, ToolFreeOperation>,
) {
  const { instanceId } = request.modelSelection;
  const generators = yield* Effect.serviceOption(TextGenerators.TextGenerators);
  const runner = Option.isSome(generators) ? yield* generators.value.runner(instanceId) : undefined;
  if (runner) return yield* runner(request);
  const gate = yield* Effect.serviceOption(ProviderInstallationGate.ProviderInstallationGate);
  return yield* Option.isSome(gate)
    ? gate.value.execute(instanceId, runProvider(request))
    : runProvider(request);
});
