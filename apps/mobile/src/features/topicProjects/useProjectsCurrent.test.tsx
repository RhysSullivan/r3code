import { RegistryContext } from "@effect/atom-react";
import {
  type EnvironmentConnectionPhase,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type PreparedConnection,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { createTopicProjectAtoms } from "@t3tools/client-runtime/state/topic-projects";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { RestWhileHidden } from "../../native/RestWhileHidden";
import { useProjectsCurrent } from "./useProjectsCurrent";

type Phases = Readonly<Record<"a" | "b", EnvironmentConnectionPhase>>;

const LAST = EnvironmentId.make("last");

const preparedFor = (environmentId: EnvironmentId): PreparedConnection => {
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: environmentId,
    httpBaseUrl: `https://${environmentId}.example.test`,
    wsBaseUrl: `wss://${environmentId}.example.test`,
  });
  return {
    environmentId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: target.wsBaseUrl,
    httpAuthorization: { _tag: "Bearer", token: "test" },
    target,
  };
};

/** The machines whose projects a list asks for, in that order, while machines come and go. */
function projectList() {
  const asked: string[] = [];
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        run: (environmentId: EnvironmentId, effect: Effect.Effect<unknown>) =>
          SubscriptionRef.make(Option.some(preparedFor(environmentId))).pipe(
            Effect.flatMap((prepared) =>
              Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, {
                prepared,
              } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
            ),
          ),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          asked.push(new URL(request.url).hostname.split(".")[0]!);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json({ projects: [] })),
          );
        }),
      ),
    ),
  );
  const registry = AtomRegistry.make();
  const phasesAtom = Atom.make<Phases>({ a: "connecting", b: "connecting" });
  const foregroundReturnsAtom = Atom.make(0);
  const projects = createTopicProjectAtoms({
    runtime,
    registry,
    environmentsAtom: Atom.make((get) =>
      Object.entries(get(phasesAtom)).map(([id, connectionState]) => ({
        environmentId: EnvironmentId.make(id),
        environmentLabel: id,
        connectionState,
      })),
    ),
    sessionStateAtom: () => Atom.make(AsyncResult.initial()),
    threadShellsAtom: Atom.make([]),
    foregroundReturnsAtom,
  });
  function List() {
    useProjectsCurrent(projects, true);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const list = <List />;
  /** What `change` asked for. A last request of our own ends after all that it started. */
  const askedAfter = async (change: () => void) => {
    await act(async () => change());
    await act(() => projects.refreshTopicProjects([LAST]));
    return asked.splice(0).filter((id) => id !== LAST);
  };
  return {
    askedAfter,
    show: (isHidden = false) =>
      root.render(
        <RegistryContext value={registry}>
          <RestWhileHidden isHidden={isHidden}>{list}</RestWhileHidden>
        </RegistryContext>,
      ),
    connect: (phases: Partial<Phases>) =>
      registry.update(phasesAtom, (current) => ({ ...current, ...phases })),
    returnToApp: () => registry.update(foregroundReturnsAtom, (returns) => returns + 1),
    end: async () => {
      await act(async () => root.unmount());
      registry.dispose();
    },
  };
}

let list: ReturnType<typeof projectList>;
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  list = projectList();
  expect(await list.askedAfter(() => list.show())).toEqual([]);
});
afterEach(() => list.end());

it("asks each machine once when two connect together", async () => {
  const asked = await list.askedAfter(() => {
    list.connect({ a: "connected" });
    list.connect({ b: "connected" });
  });
  expect(asked).toEqual(["a", "b"]);
});

it("asks nobody when a machine is back before the list draws again", async () => {
  await list.askedAfter(() => list.connect({ a: "connected", b: "connected" }));
  const asked = await list.askedAfter(() => {
    list.connect({ b: "reconnecting" });
    list.connect({ b: "connected" });
  });
  expect(asked).toEqual([]);
});

it("asks a machine that connected while the list was hidden once it shows again", async () => {
  await list.askedAfter(() => list.show(true));
  expect(await list.askedAfter(() => list.connect({ a: "connected" }))).toEqual([]);
  expect(await list.askedAfter(() => list.show())).toEqual(["a"]);
});

it("asks all connected machines again when the user comes back to the app", async () => {
  await list.askedAfter(() => list.connect({ a: "connected", b: "connected" }));
  expect(await list.askedAfter(list.returnToApp)).toEqual(["a", "b"]);
});
