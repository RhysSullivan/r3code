import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionCatalogEntry,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { createEnvironmentPresentationAtoms } from "@t3tools/client-runtime/state/presentation";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { threadLinkOpensReadOnly } from "./threadLinkOpen";

const main = EnvironmentId.make("environment:main");
const second = EnvironmentId.make("environment:second");

/** What the app's presentation atoms report for `environmentId`, saved in `phase` or not at all. */
const presentationOf = (
  environmentId: EnvironmentId,
  phase: SupervisorConnectionState["phase"] | null,
) => {
  const entry: ConnectionCatalogEntry = {
    target: new PrimaryConnectionTarget({
      environmentId,
      label: environmentId,
      httpBaseUrl: "https://example.test",
      wsBaseUrl: "wss://example.test",
    }),
    enabled: true,
    profile: Option.none(),
  };
  const state: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    phase: phase ?? "available",
  };
  const { presentationAtom } = createEnvironmentPresentationAtoms({
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map(phase === null ? [] : [[environmentId, entry]]),
    }),
    stateAtom: () => Atom.make(AsyncResult.success(state)),
    serverConfigValueAtom: () => Atom.make(null),
  });
  return AtomRegistry.make().get(presentationAtom(environmentId));
};

it.each([
  { linkedName: "Second", own: null, target: second, readOnly: true },
  { linkedName: null, own: null, target: second, readOnly: true },
  { linkedName: undefined, own: null, target: second, readOnly: false },
  { linkedName: "Second", own: "connected", target: second, readOnly: false },
  { linkedName: null, own: "connected", target: second, readOnly: false },
  { linkedName: "Second", own: "offline", target: second, readOnly: true },
  { linkedName: null, own: "offline", target: second, readOnly: false },
  { linkedName: null, own: "connected", target: main, readOnly: false },
  { linkedName: null, own: null, target: main, readOnly: false },
] as const)(
  "a tap on a thread of $target opens read-only: $readOnly (link $linkedName, own $own)",
  ({ linkedName, own, target, readOnly }) => {
    expect(
      threadLinkOpensReadOnly({
        environmentId: target,
        viaEnvironmentId: main,
        linkedName,
        own: presentationOf(target, own),
      }),
    ).toBe(readOnly);
  },
);
