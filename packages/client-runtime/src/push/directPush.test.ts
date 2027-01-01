import { expect, it, vi } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PushDevice } from "@t3tools/contracts/chatNotification";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createDirectPush } from "./directPush.ts";

const ALERTS = EnvironmentId.make("alerts-phones");
const TARGET = new PrimaryConnectionTarget({
  environmentId: ALERTS,
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const PREPARED: PreparedConnection = {
  environmentId: ALERTS,
  label: TARGET.label,
  httpBaseUrl: "https://environment.example.test",
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};
const ADDRESS = {
  token: "ab".repeat(32),
  service: "production",
  bundleId: "com.example.phone",
  phone: "68753A44-4D6F-1226-9C60-0050E4C00067",
} satisfies Partial<PushDevice>;
const DONE = "d0".repeat(16);
const OPEN = "0a".repeat(16);
const shown = (identifier: string, alertId: string) => ({
  request: { identifier, content: { data: { environmentId: ALERTS, alertId } } },
});

it.effect("gives the machine this phone's address, and takes it back without permission", () =>
  Effect.gen(function* () {
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: TARGET,
      state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
      session: yield* SubscriptionRef.make(Option.none<RpcSession>()),
      prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
      checkHttpOrigin: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
    const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
    const requests: Array<{ readonly method: string; readonly body: unknown }> = [];
    const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (made) =>
      Effect.sync(() => made.dispose()),
    );
    const reported: Array<EnvironmentId> = [];
    let touch = () => undefined as void;
    let wasJustOpened = true;
    const environmentsAtom = Atom.make<
      ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly connectionState: string }>
    >([]);
    const phone = { state: "active", isAllowed: true, dismissed: new Array<string>() };
    const services = yield* Effect.context();
    const push = createDirectPush({
      label: "test",
      runtime: Atom.runtime(
        Layer.mergeAll(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
            run,
          } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
          RpcHttp.layerRemoteHttpClient(async (input, init) => {
            const request = new Request(input, init);
            const text = await request.text();
            requests.push({ method: request.method, body: text === "" ? null : JSON.parse(text) });
            return request.method === "PUT"
              ? Response.json({ registered: true, dismiss: [DONE] })
              : new Response(null, { status: 204 });
          }),
        ),
      ),
      registry,
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- the apps hand in a function that gives a promise
      run: Effect.runPromiseExitWith(services),
      serverConfigsAtom: Atom.make(
        new Map([
          [ALERTS, { environment: { capabilities: { directPush: true, userPresence: true } } }],
          [EnvironmentId.make("does-not"), { environment: { capabilities: {} } }],
        ]),
      ),
      environmentsAtom,
      foregroundReturnsAtom: Atom.make(0),
      presence: {
        reportThere: (environmentId) => void reported.push(environmentId),
        onUserTouch: (listener) => {
          touch = listener;
          return () => undefined;
        },
        wasTouchWithin: () => wasJustOpened,
      },
      platform: {
        isSupported: true,
        appState: () => phone.state,
        askPermission: async () => phone.isAllowed,
        readAddress: async () => ADDRESS,
        shownAlerts: async () => [shown("one", DONE), shown("two", OPEN)],
        dismissAlert: async (identifier) => void phone.dismissed.push(identifier),
      },
    });
    const register = Effect.promise(() => push.register());
    const connect = Effect.sync(() =>
      registry.set(environmentsAtom, [
        { environmentId: ALERTS, connectionState: "connected" },
        { environmentId: EnvironmentId.make("does-not"), connectionState: "connected" },
      ]),
    );
    yield* connect;

    yield* register;
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    const sent = { ...ADDRESS, shown: [DONE, OPEN], timeZone };
    expect(requests).toEqual([{ method: "PUT", body: sent }]);
    expect(phone.dismissed).toEqual(["one"]);
    expect(registry.get(push.registeredAtom)).toEqual({ [ALERTS]: true });

    // Woken in the background, it is not the user who is there.
    requests.length = 0;
    phone.state = "background";
    yield* register;
    expect(requests).toEqual([]);

    // Another app of ours on this phone gets the alerts then.
    phone.state = "active";
    phone.isAllowed = false;
    yield* register;
    expect(requests).toEqual([{ method: "DELETE", body: null }]);
    expect(registry.get(push.registeredAtom)).toEqual({ [ALERTS]: false });

    // That the user is there is said for a touch, at most every few seconds.
    phone.state = "background";
    vi.useFakeTimers({ toFake: ["performance"] });
    const stop = push.install();
    expect(reported).toEqual([]);
    touch();
    touch();
    expect(reported).toEqual([ALERTS]);
    vi.advanceTimersByTime(60_000);
    expect(reported).toEqual([ALERTS]);
    touch();
    expect(reported).toEqual([ALERTS, ALERTS]);
    // The one that opened the app came before the machine was reached.
    vi.advanceTimersByTime(60_000);
    registry.set(environmentsAtom, []);
    yield* connect;
    expect(reported).toHaveLength(3);
    wasJustOpened = false;
    vi.advanceTimersByTime(60_000);
    registry.set(environmentsAtom, []);
    yield* connect;
    expect(reported).toHaveLength(3);
    stop();
    vi.useRealTimers();
  }).pipe(Effect.scoped),
);
