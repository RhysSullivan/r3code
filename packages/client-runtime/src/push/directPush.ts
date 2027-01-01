// oxlint-disable effecttsgo/global-console -- the apps install this for as long as they run, outside an Effect runtime
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PushDevice } from "@t3tools/contracts/chatNotification";
import * as Exit from "effect/Exit";
import * as Atom from "effect/reactivity/Atom";

import { executeConnectedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";
import { createEnvironmentCommand } from "../state/runtime.ts";
import { directAlertsShown } from "./notificationPayload.ts";
import type { createUserPresence, PushClient } from "./userPresence.ts";

const REQUEST_TIMEOUT_MS = 15_000;
/** Short, since the device used last gets the alerts. */
const SAY_AGAIN_MS = 5_000;
/** The touch that opened the app came before its machines were reached. */
const OPENED_WITHIN_MS = 30_000;

/** What only the phone can do. */
export interface DirectPushPlatform {
  /** Only iPhones are alerted this way. */
  readonly isSupported: boolean;
  /** `active`, `inactive` or `background`. */
  readonly appState: () => string | null | undefined;
  /** Asks the user once whether the app may alert them. */
  readonly askPermission: () => Promise<boolean>;
  /** Null for a build that Apple has no address for. */
  readonly readAddress: () => Promise<Pick<
    PushDevice,
    "token" | "service" | "bundleId" | "phone"
  > | null>;
  /** Apple moved the phone to another address. Absent where only the next start tells. */
  readonly onAddressMoved?: (listener: () => void) => { readonly remove: () => void };
  /** The alerts it still shows, as `expo-notifications` gives them. */
  readonly shownAlerts: () => Promise<ReadonlyArray<unknown>>;
  readonly dismissAlert: (identifier: string) => Promise<void>;
}

/** Lets the user's own machines alert this phone, without T3 Connect. */
export function createDirectPush<R, ER>(
  client: PushClient<R, ER> & {
    readonly environmentsAtom: Atom.Atom<
      ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly connectionState: string }>
    >;
    /** Changes whenever the app comes back to the front. */
    readonly foregroundReturnsAtom: Atom.Atom<number>;
    readonly presence: Pick<
      ReturnType<typeof createUserPresence>,
      "reportThere" | "onUserTouch" | "wasTouchWithin"
    >;
    readonly platform: DirectPushPlatform;
  },
) {
  const { label, platform, presence, registry, runtime, serverConfigsAtom } = client;

  /** The machines that alert this phone by themselves. */
  const environmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
    platform.isSupported
      ? [...get(serverConfigsAtom)].flatMap(([id, config]) =>
          config.environment.capabilities.directPush === true ? [id] : [],
        )
      : [],
  ).pipe(Atom.withLabel(`${label}:direct-push-environments`));

  /** As text, so that it changes only with who is there. */
  const reachableAtom = Atom.make((get) => {
    const connected = new Set(
      get(client.environmentsAtom).flatMap(({ connectionState, environmentId }) =>
        connectionState === "connected" ? [environmentId] : [],
      ),
    );
    return JSON.stringify(get(environmentIdsAtom).filter((id) => connected.has(id)));
  }).pipe(Atom.withLabel(`${label}:direct-push-reachable`));

  /** Those that want to hear that the user is there. As text for the same reason. */
  const presenceAtom = Atom.make((get) => {
    const configs = get(serverConfigsAtom);
    return JSON.stringify(
      (JSON.parse(get(reachableAtom)) as EnvironmentId[]).filter(
        (id) => configs.get(id)?.environment.capabilities.userPresence === true,
      ),
    );
  }).pipe(Atom.withLabel(`${label}:user-presence-environments`));

  /** The machines that have this phone's address with Apple. */
  const registeredAtom = Atom.make<Readonly<Record<string, boolean>>>({}).pipe(
    Atom.keepAlive,
    Atom.withLabel(`${label}:direct-push-registered`),
  );

  const registerDevice = createEnvironmentCommand(runtime, {
    label: "environment-data:server:register-push-device",
    execute: (payload: PushDevice) =>
      executeConnectedEnvironmentHttpRequest({
        group: "notifications",
        method: "PUT",
        url: (urls) => urls.registerDevice(),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client: api, headers }) => api.registerDevice({ headers, payload }),
      }),
  });

  const forgetDevice = createEnvironmentCommand(runtime, {
    label: "environment-data:server:forget-push-device",
    execute: () =>
      executeConnectedEnvironmentHttpRequest({
        group: "notifications",
        method: "DELETE",
        url: (urls) => urls.forgetDevice(),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client: api, headers }) => api.forgetDevice({ headers }),
      }),
  });

  const setRegistered = (environmentId: EnvironmentId, isRegistered: boolean) =>
    registry.update(registeredAtom, (known) =>
      (known[environmentId] ?? false) === isRegistered
        ? known
        : { ...known, [environmentId]: isRegistered },
    );

  /**
   * Gives each machine this phone's address with Apple, and takes alerts off the lock screen that
   * are done with. iOS asks the user once whether the app may alert them.
   */
  async function register(): Promise<void> {
    const environmentIds = JSON.parse(registry.get(reachableAtom)) as EnvironmentId[];
    if (environmentIds.length === 0 || platform.appState() === "background") return;
    if (!(await platform.askPermission())) {
      for (const environmentId of environmentIds) {
        setRegistered(environmentId, false);
        await client.run(forgetDevice.run(registry, { environmentId, input: undefined }));
      }
      return;
    }
    const address = await platform.readAddress();
    if (address === null) return;
    const alerts = directAlertsShown(await platform.shownAlerts());
    for (const environmentId of environmentIds) {
      const shown = alerts.filter((alert) => alert.environmentId === environmentId);
      const result = await client.run(
        registerDevice.run(registry, {
          environmentId,
          input: {
            ...address,
            shown: [...new Set(shown.map(({ alertId }) => alertId))].slice(0, 200),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
        }),
      );
      if (Exit.isFailure(result)) continue;
      setRegistered(environmentId, result.value.registered);
      const isDone = new Set(result.value.dismiss);
      for (const { alertId, identifier } of shown) {
        if (isDone.has(alertId)) await platform.dismissAlert(identifier);
      }
    }
  }

  let running = Promise.resolve();
  let isWaiting = false;
  /** Now, or once more after the one that is under way. */
  const registerSoon = () => {
    if (isWaiting) return;
    isWaiting = true;
    running = running.then(async () => {
      isWaiting = false;
      try {
        await register();
      } catch (error) {
        console.warn("[notifications] could not register for alerts", error);
      }
    });
  };

  const saidAt = new Map<EnvironmentId, number>();
  /** An app that is only open says nothing. */
  const sayThere = () => {
    const now = performance.now();
    for (const environmentId of JSON.parse(registry.get(presenceAtom)) as EnvironmentId[]) {
      if (now - (saidAt.get(environmentId) ?? Number.NEGATIVE_INFINITY) < SAY_AGAIN_MS) continue;
      saidAt.set(environmentId, now);
      presence.reportThere(environmentId);
    }
  };

  /** Registers whenever a machine is reached, the app comes back to the front, or Apple moves the phone. */
  function install(): () => void {
    if (!platform.isSupported) return () => undefined;
    const stops = [
      registry.subscribe(reachableAtom, registerSoon, { immediate: true }),
      registry.subscribe(client.foregroundReturnsAtom, registerSoon),
      registry.subscribe(presenceAtom, () => {
        if (presence.wasTouchWithin(OPENED_WITHIN_MS)) sayThere();
      }),
      presence.onUserTouch(sayThere),
    ];
    const moves = platform.onAddressMoved?.(registerSoon);
    return () => {
      for (const stop of stops) stop();
      moves?.remove();
    };
  }

  return { environmentIdsAtom, registeredAtom, register, install };
}
