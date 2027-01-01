import { getCloudSpeechKeys, getSpeechSynthesisModels } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SpeechSynthesisProvider } from "@t3tools/contracts/readAloud";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentSession } from "./server.ts";

/** What a provider offers on an environment, and which speech keys that environment has. */
const speechCatalogs = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((provider: SpeechSynthesisProvider) =>
    connectionAtomRuntime
      .atom((get) => {
        const prepared = Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(environmentId)),
        );
        if (prepared === null) return Effect.succeed(null);
        return Effect.all(
          {
            catalog: getSpeechSynthesisModels(prepared, provider),
            keys:
              provider === "local"
                ? Effect.succeed(null)
                : getCloudSpeechKeys(prepared).pipe(Effect.orElseSucceed(() => null)),
          },
          { concurrency: "unbounded" },
        );
      })
      .pipe(Atom.withLabel(`nitro:speech-catalog:${environmentId}:${provider}`)),
  ),
);

const noSpeechCatalog = connectionAtomRuntime
  .atom(Effect.succeed(null))
  .pipe(Atom.withLabel("nitro:speech-catalog:none"));

export const speechCatalogAtom = (
  environmentId: EnvironmentId | null,
  provider: SpeechSynthesisProvider | "off" | "system",
) =>
  environmentId === null || provider === "off" || provider === "system"
    ? noSpeechCatalog
    : speechCatalogs(environmentId)(provider);
