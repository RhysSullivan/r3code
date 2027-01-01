import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UserPresence } from "@t3tools/contracts/chatNotification";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { executeConnectedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";
import { createEnvironmentCommand } from "../state/runtime.ts";

const REQUEST_TIMEOUT_MS = 10_000;

export interface PushClient<R, ER> {
  /** Which app, in labels. */
  readonly label: string;
  readonly runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient | R,
    ER
  >;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly run: <A, E>(effect: Effect.Effect<A, E>) => Promise<Exit.Exit<A, E>>;
  /** Of the machines the phone is paired with. */
  readonly serverConfigsAtom: Atom.Atom<
    ReadonlyMap<
      EnvironmentId,
      {
        readonly environment: {
          readonly capabilities: {
            readonly directPush?: boolean | undefined;
            readonly userPresence?: boolean | undefined;
          };
        };
      }
    >
  >;
}

/** Says on which machines the user is there, and what they have in front of them. */
export function createUserPresence<R, ER>(client: PushClient<R, ER>) {
  const reportPresence = createEnvironmentCommand(client.runtime, {
    label: "environment-data:server:report-presence",
    execute: (payload: UserPresence) =>
      executeConnectedEnvironmentHttpRequest({
        group: "notifications",
        method: "POST",
        url: (urls) => urls.reportPresence(),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client: api, headers }) => api.reportPresence({ headers, payload }),
      }),
  });
  const report = (environmentId: EnvironmentId, input: UserPresence) =>
    void client.run(reportPresence.run(client.registry, { environmentId, input }));

  let touchedAt = Number.NEGATIVE_INFINITY;
  const listeners = new Set<() => void>();
  return {
    /** The user does something in the app. */
    reportThere: (environmentId: EnvironmentId) => report(environmentId, { on: "phone" }),
    /** The user had these messages of a chat in front of them. */
    reportSeen: ({ environmentId, threadId }: ScopedThreadRef, ids: ReadonlyArray<string>) => {
      const config = client.registry.get(client.serverConfigsAtom).get(environmentId);
      if (config?.environment.capabilities.userPresence !== true) return;
      report(environmentId, { on: "phone", sees: { threadId, ids: ids.slice(0, 100) } });
    },
    /** The user touched the app, or brought it to the front. */
    noteUserTouch: () => {
      touchedAt = performance.now();
      for (const listener of listeners) listener();
    },
    wasTouchWithin: (ms: number) => performance.now() - touchedAt < ms,
    onUserTouch: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
