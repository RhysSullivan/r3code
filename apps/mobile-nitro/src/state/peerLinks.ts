import { environmentThreadShells } from "./threads.ts";
import { createCaptainReachAtom } from "@t3tools/client-runtime/state/captain";
import { useAtomValue } from "@effect/atom-react";
import {
  linkableMachines,
  type LinkableMachine,
  offersLinkedEnvironments,
} from "@t3tools/client-runtime/link-request";
import {
  connectLinkedEnvironment,
  type LinkedThreadTarget,
} from "@t3tools/client-runtime/linked-thread";
import {
  createPeerLinkEnvironmentAtoms,
  createThreadHandoffEnvironmentAtoms,
} from "@t3tools/client-runtime/state/peerLinks";
import { createPeerPairingCodeCommand } from "@t3tools/client-runtime/state/peerPairingCode";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { threadContextsOutsideEnvironment } from "@t3tools/shared/composerContextReferences";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Result from "effect/Result";
import { useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { buildPairingUrl } from "@t3tools/client-runtime/pairing-links";
import { relayEnvironmentDiscovery } from "./cloud.ts";
import {
  connectExpectedPairingUrl,
  environmentPresentations,
  reachesEnvironment,
} from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";

export const peerLinkEnvironment = createPeerLinkEnvironmentAtoms(connectionAtomRuntime);

/** Where else the listed captains can take over threads. */
export const captainReachAtom = createCaptainReachAtom({
  listedCaptainsAtom: environmentThreadShells.listedCaptainsAtom,
  linkNamesAtom: (environmentId) => peerLinkEnvironment.names({ environmentId, input: {} }),
});
export const threadHandoffEnvironment = createThreadHandoffEnvironmentAtoms(connectionAtomRuntime);

const mintPairingCode = createPeerPairingCodeCommand(connectionAtomRuntime);

const NO_LINKS = Atom.make(AsyncResult.initial<{ readonly links: ReadonlyArray<never> }>());
const NO_LINK_NAMES: ReturnType<typeof peerLinkEnvironment.names> = Atom.make(
  AsyncResult.initial(),
);
const NO_PERMISSION = Atom.make(false);

/** Whether `environmentId` offers links and this app may move its threads over one. */
export function useCanMoveThreads(environmentId: EnvironmentId | null): boolean {
  const permitted = useAtomValue(
    environmentId === null
      ? NO_PERMISSION
      : threadHandoffEnvironment.start.permissionAtom(environmentId),
  );
  return useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      permitted &&
      offersLinkedEnvironments(environmentId === null ? undefined : configs.get(environmentId)),
  );
}

/**
 * The first thread a draft names that no agent on `environmentId` can read, as it is neither there
 * nor on a machine that one links to. Undefined also while its links are being read.
 */
export function useFindThreadOutOfReach(environmentId: EnvironmentId | null) {
  const offered = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => environmentId !== null && offersLinkedEnvironments(configs.get(environmentId)),
  );
  const names = useAtomValue(
    offered && environmentId !== null
      ? peerLinkEnvironment.names({ environmentId, input: {} })
      : NO_LINK_NAMES,
  );
  return (text: string, context: OrchestrationMessageContext | undefined) =>
    environmentId === null || context === undefined || (offered && AsyncResult.isInitial(names))
      ? undefined
      : threadContextsOutsideEnvironment({
          text,
          records: context.records,
          environmentId,
          linkedEnvironments: new Map(
            (AsyncResult.getOrElse(names, () => null)?.links ?? []).map((link) => [
              link.environmentId,
              link.label,
            ]),
          ),
        })[0];
}

/** apps/mobile's useLinkableMachines: the user's other machines, Connect-only ones included. */
export function useLinkableMachines(
  environmentId: EnvironmentId,
  enabled = true,
): ReadonlyArray<LinkableMachine> {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);
  const links = useAtomValue(
    enabled ? peerLinkEnvironment.list({ environmentId, input: {} }) : NO_LINKS,
  );
  if (!enabled) return [];
  return linkableMachines({
    environments: [...presentations.entries()].map(([id, presentation]) => ({
      ...presentation,
      environmentId: id,
    })),
    threadEnvironmentId: environmentId,
    links: AsyncResult.getOrElse(links, () => null)?.links ?? [],
    connect: discovery.environments,
  });
}

export type LinkedEnvironmentConnectState =
  | { readonly phase: "idle" | "connecting" }
  | { readonly phase: "unreachable"; readonly label: string };

/**
 * Connects this app to the environment `target` lives in. One step when the linking environment
 * can get a pairing for this app.
 */
export function useConnectLinkedEnvironment(target: LinkedThreadTarget) {
  const mayPair = useAtomValue(
    peerLinkEnvironment.pairClient.permissionAtom(target.viaEnvironmentId),
  );
  const [state, setState] = useState<LinkedEnvironmentConnectState>({ phase: "idle" });
  const quiet = { reportFailure: false, reportDefect: false } as const;
  const connect = async () => {
    setState({ phase: "connecting" });
    const outcome = await connectLinkedEnvironment({
      label: target.label,
      requestPairing: async () => {
        if (!mayPair) return null;
        const result = await runAtomCommand(
          appAtomRegistry,
          peerLinkEnvironment.pairClient,
          {
            environmentId: target.viaEnvironmentId,
            input: { environmentId: target.environmentId },
          },
          quiet,
        );
        return result._tag === "Success" ? result.value : null;
      },
      reaches: async (host) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          reachesEnvironment,
          { host, environmentId: target.environmentId },
          quiet,
        );
        return result._tag === "Success" && result.value;
      },
      pair: async ({ host, pairingCode }) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          connectExpectedPairingUrl,
          {
            pairingUrl: buildPairingUrl(host, pairingCode),
            expectedEnvironmentId: target.environmentId,
          },
          quiet,
        );
        return result._tag === "Success";
      },
    });
    setState(
      outcome.type === "unreachable"
        ? { phase: "unreachable", label: outcome.label }
        : { phase: "idle" },
    );
    return outcome;
  };
  return { state, connect };
}

/**
 * A fresh pairing code minted on `environmentId` with this client's session there, for linking
 * with `access`. Fails with `PeerPairingCodeError` when the session may not create one.
 */
export async function mintPairingCodeOn(
  environmentId: EnvironmentId,
  access: AuthMcpClientAccess,
): Promise<Result.Result<string, unknown>> {
  const result = await runAtomCommand(
    appAtomRegistry,
    mintPairingCode,
    { environmentId, input: access },
    { reportFailure: false },
  );
  return result._tag === "Success"
    ? Result.succeed(result.value)
    : Result.fail(squashAtomCommandFailure(result));
}
