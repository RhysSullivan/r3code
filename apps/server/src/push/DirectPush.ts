import { AuthSessionId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PushDevice,
  type PushDeviceResult,
  type AlertOfferEvent,
  type AlertTake,
  type UserPresence,
  PUSH_REPLY_CATEGORY,
} from "@t3tools/contracts/chatNotification";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { mentionRows } from "../agentGroups/agentGroups.ts";
import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChatNotificationStore from "../topicProjects/ChatNotificationStore.ts";
import { readOpenCards } from "../topicProjects/openCards.ts";
import { projectNameOf } from "../topicProjects/projectNames.ts";
import * as TopicProjectStore from "../topicProjects/TopicProjectStore.ts";
import { NO_WORK_DONE } from "../topicProjects/workDone.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { APPLE_PUSH, type ApnsOutcome, sendToApple } from "./apns.ts";
import { type DirectPushConfig, makeConfigReader } from "./directPushConfig.ts";
import {
  type AlertText,
  alertText,
  ANSWERS_WITHIN,
  mostUrgentFirst,
  type Offered,
  type Plan,
  planAlerts,
  type PlanInput,
  SUMMARY,
} from "./planAlerts.ts";
import { alertIdOf, openPushAlerts, type PushAlert } from "./pushAlerts.ts";
import * as SeenMessages from "./SeenMessages.ts";

const STATE_SECRET = "direct-push";
const DAY_MS = 24 * 60 * 60 * 1_000;
const FORGET_AFTER_MS = 30 * DAY_MS;
/** How many sounds are remembered, to tell whether the user has answered any of the last ones. */
const SOUNDS_KEPT = 20;
/** After a start they need a moment to say so, or the phone would be alerted for nothing. */
const HEAR_CLIENTS = "60 seconds";
const TOKEN_LASTS_MS = 50 * 60 * 1_000;
const TOKEN = /^[\w-]+\.[\w-]+\.[\w-]+$/u;
const RETRY_MS = [15_000, 30_000, 60_000, 5 * 60_000, 10 * 60_000] as const;
/** News comes in bursts. */
const SETTLE_DOWN = "1 second";
const LOOK_AGAIN_MS = 5 * 60_000;

const Device = Schema.Struct({
  /** Stays when Apple gives the phone a new token. */
  id: Schema.String,
  /** Ends with the session that registered it. */
  sessionId: AuthSessionId,
  token: PushDevice.fields.token,
  service: PushDevice.fields.service,
  /** The app it is. Absent for one from before there could be others than the configured one. */
  topic: Schema.optionalKey(Schema.String),
  phone: PushDevice.fields.phone,
  /** What was there before is no news to it. */
  since: Schema.String,
  timeZone: PushDevice.fields.timeZone,
  /** Another app of its phone has the alerts, and the number on its icon was taken away. */
  isQuiet: Schema.optionalKey(Schema.Literal(true)),
});
type Device = typeof Device.Type;

/** A decision about one notification, which is made once. */
const Told = Schema.Struct({
  key: Schema.String,
  about: Schema.String,
  at: Schema.String,
  /**
   * The devices that still have to get it, by id. A phone gets it in one of its apps, but all of
   * them are here: the version before this one tells each and knows only today's app. A phone is
   * taken out before each try.
   */
  to: Schema.Array(Schema.String),
  /** Those it is sent to once more, because nobody knows whether the first one arrived. */
  unsure: Schema.optionalKey(Schema.Array(Schema.String)),
  /** What it shares its alert with. Absent when the phone stayed quiet. */
  group: Schema.optionalKey(Schema.String),
  isLoud: Schema.optionalKey(Schema.Boolean),
  toldAt: Schema.optionalKey(Schema.Number),
  /** The user had it in front of them since, so its alert is done with. */
  isSeen: Schema.optionalKey(Schema.Literal(true)),
  /** Why the phone was alerted or not, for when somebody asks. */
  why: Schema.optionalKey(Schema.String),
});
type Told = typeof Told.Type;

/** An alert a phone may show. */
const Out = Schema.Struct({
  group: Schema.String,
  title: Schema.String,
  body: Schema.optionalKey(Schema.String),
  loudAt: Schema.Number,
  isStuck: Schema.Boolean,
  /** Its id on the phone, where that is not made of the group alone. */
  id: Schema.optionalKey(Schema.String),
  /** The devices that have the newest word on it, one for each phone. Absent when from before. */
  on: Schema.optionalKey(Schema.Array(Schema.String)),
});
type Out = typeof Out.Type;

const State = Schema.Struct({
  version: Schema.Literal(1),
  devices: Schema.Array(Device),
  told: Schema.Array(Told),
  out: Schema.Array(Out).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  sounds: Schema.Array(Schema.Number).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Of several phones the one in use, by `phoneOf`. Only that one is alerted. */
  phone: Schema.optionalKey(Schema.String),
  /** Without any phone, what the last one had been told up to. The next one is told the rest. */
  since: Schema.optionalKey(Schema.String),
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const decodeState = Schema.decodeEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const NOTHING: State = { version: 1, devices: [], told: [], out: [], sounds: [] };

class PushTokenError extends Schema.TaggedError<PushTokenError>()("PushTokenError", {
  exitCode: Schema.NullOr(Schema.Number),
}) {
  override get message(): string {
    return "The command for the push token gave none.";
  }
}

/** Alerts iPhones to what comes into Notifications, straight through Apple. */
export class DirectPush extends Context.Service<
  DirectPush,
  {
    /** Also says which alerts on the phone are done with. */
    readonly register: (
      sessionId: AuthSessionId,
      device: PushDevice,
    ) => Effect.Effect<PushDeviceResult>;
    readonly forget: (sessionId: AuthSessionId) => Effect.Effect<void>;
    /** The user did something in T3 Code there this moment. */
    readonly userIsThere: (presence: UserPresence, sessionId: AuthSessionId) => Effect.Effect<void>;
    /** What comes for the user while this window is the one they are in. */
    readonly offers: (window: string) => Stream.Stream<AlertOfferEvent>;
    /** Such a window can show it, so the phone stays quiet for now. False when that is too late. */
    readonly take: (taken: AlertTake) => Effect.Effect<boolean>;
    /** One value whenever they changed the device or saw something, which can end an alert. */
    readonly returns: Stream.Stream<void>;
    /** Sends what is due, and says when to look again. */
    readonly sendDue: Effect.Effect<number>;
  }
>()("t3/push/DirectPush") {}

/** Before alerts were shared, each had its own. */
const groupOf = ({ group, about }: Pick<Told, "group" | "about">) => group ?? about;

/** Two apps on one iPhone share it. */
const phoneOf = ({ phone, id }: Pick<Device, "phone" | "id">) => phone ?? id;
const isSamePhone = (one: Pick<Device, "phone" | "id">) => (other: Device) =>
  phoneOf(one) === phoneOf(other);
/** The apps on the phones of these devices. */
const appsWith = (devices: ReadonlyArray<Device>, ids: ReadonlyArray<string>) => {
  const meant = devices.filter(({ id }) => ids.includes(id));
  return devices.filter((device) => meant.some(isSamePhone(device)));
};
const idsOf = (devices: ReadonlyArray<Device>) => devices.map(({ id }) => id);

const DEVICE_GONE = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"]);

/** Apple does not take it for this app, whatever it thinks of the other one on that phone. */
const isRefused = (outcome: ApnsOutcome) =>
  outcome.type === "answered" &&
  outcome.status >= 400 &&
  outcome.status < 500 &&
  outcome.status !== 429;

/** Whether another try can end differently, and cannot alert the user twice. */
const canTryAgain = (outcome: ApnsOutcome) =>
  outcome.type === "unsent" ||
  (outcome.type === "answered" &&
    (outcome.status === 403 || outcome.status === 429 || outcome.status >= 500));

const isGone = (outcome: ApnsOutcome) =>
  outcome.type === "answered" && (outcome.status === 410 || DEVICE_GONE.has(outcome.reason ?? ""));

/** The apps the server may send to, the best first. */
const topicsOf = ({ topic, preferredTopics = [] }: DirectPushConfig) => [...preferredTopics, topic];

const reachable = (config: DirectPushConfig, { devices }: State) =>
  devices.filter((device) => topicsOf(config).includes(device.topic ?? config.topic));

/** Of the apps on one phone, the one that gets its alerts. Installed again, an app is there twice. */
const bestOf = (config: DirectPushConfig, apps: ReadonlyArray<Device>): Device | undefined => {
  const rank = ({ topic = config.topic }: Device) => topicsOf(config).indexOf(topic);
  return apps.toSorted((left, right) => rank(right) - rank(left)).at(-1);
};

/**
 * Which app of a phone gets an alert now. One that may have it already gets it again, or the user
 * could be alerted in both.
 */
const receiverOf = (
  config: DirectPushConfig,
  apps: ReadonlyArray<Device>,
  owed: ReadonlyArray<Told>,
): Device | undefined =>
  bestOf(
    config,
    apps.filter(({ id }) =>
      owed.some(({ to, unsure }) => to.includes(id) && unsure?.includes(id) === true),
    ),
  ) ?? bestOf(config, apps);

/** The apps of the phone that is alerted. */
const inUse = ({ devices, phone }: Pick<State, "devices" | "phone">): ReadonlyArray<Device> => {
  const used = devices.filter((device) => phoneOf(device) === phone);
  const last = devices.at(-1);
  return used.length > 0 || last === undefined ? used : devices.filter(isSamePhone(last));
};

/**
 * Leaves out an app that is gone, whoever says so. What was still to be told, and what is open and
 * only that app had, is for the other one on its phone, with one sound for all it had.
 */
const withoutDevice = (current: State, gone: Device): State => {
  const devices = current.devices.filter(({ id }) => id !== gone.id);
  const samePhone = devices.filter(isSamePhone(gone));
  // Else it goes to the phone that took its place, or may have.
  const others = idsOf(samePhone.length > 0 ? samePhone : inUse({ ...current, devices }));
  // It can register again, and gets then what still waited for it.
  if (others.length === 0) return { ...current, devices, since: gone.since };
  const had = new Set(
    current.out.flatMap(({ group, on }) => (on?.includes(gone.id) ? [group] : [])),
  );
  const isLost = ({ group, isSeen }: Told) =>
    isSeen !== true && group !== undefined && had.has(group);
  const latest = current.told.findLast(isLost)?.group;
  return {
    ...current,
    devices,
    out: current.out.map((one) =>
      had.has(one.group) ? { ...one, on: one.on?.filter((id) => id !== gone.id) ?? [] } : one,
    ),
    told: current.told.map((one) => {
      const isOwed = one.to.includes(gone.id);
      if (!isOwed && !isLost(one)) return one;
      const to = [...new Set([...one.to.filter((id) => id !== gone.id), ...others])];
      return one.to.length > 0
        ? { ...one, to }
        : { ...one, to, isLoud: one.group === latest && one.isLoud === true };
    }),
  };
};

/** Until now each device had every alert that was out. */
const withOwners = (current: State): State => ({
  ...current,
  out: current.out.map((one) =>
    one.on === undefined ? { ...one, on: idsOf(current.devices) } : one,
  ),
});

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const topicProjects = yield* TopicProjectStore.TopicProjectStore;
  const groups = yield* AgentGroupStore.AgentGroupStore;
  const workflows = yield* Workflows.Workflows;
  const projects = yield* ProjectService.ProjectService;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const processes = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const readConfig = yield* makeConfigReader(stateDir);

  const stored = yield* secrets.get(STATE_SECRET).pipe(
    Effect.flatMap((bytes) =>
      Option.isNone(bytes)
        ? Effect.succeed(NOTHING)
        : decodeState(new TextDecoder().decode(bytes.value)).pipe(Effect.map(withOwners)),
    ),
    // Phones register again when they are next opened.
    Effect.catchCause((cause) =>
      Effect.logError("Could not read which phones get alerts", { cause }).pipe(Effect.as(NOTHING)),
    ),
  );
  const state = yield* Ref.make(stored);
  const writes = yield* Semaphore.make(1);
  const change = (edit: (current: State) => State) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        const next = edit(current);
        if (next === current) return;
        const json = yield* encodeState(next);
        yield* secrets.set(STATE_SECRET, new TextEncoder().encode(json));
        yield* Ref.set(state, next);
      }).pipe(Effect.orDie),
    );
  /** When the user last did something, by where. Clients say it again soon after a restart. */
  const used = { computer: 0, window: "", phone: 0 };
  /** What the windows were asked to show, by the alert's key. */
  const offered = new Map<string, Offered & { readonly window: string }>();
  const offers = yield* PubSub.unbounded<{
    readonly window: string;
    readonly event: AlertOfferEvent;
  }>();
  const openIn = (window: string): AlertOfferEvent => ({
    type: "open",
    keys: [...offered].flatMap(([key, offer]) => (offer.window === window ? [key] : [])),
  });
  const startedAt = yield* Clock.currentTimeMillis;
  const returned = yield* PubSub.sliding<void>(1);
  const seen = yield* SeenMessages.SeenMessages;
  const usePhone = (isIt: (device: Device) => boolean) =>
    change((current) => {
      const device = current.devices.find(isIt);
      return device === undefined || current.phone === phoneOf(device)
        ? current
        : { ...current, phone: phoneOf(device) };
    });
  const userIsThere: DirectPush["Service"]["userIsThere"] = Effect.fn("DirectPush.userIsThere")(
    function* ({ on, sees, window = "" }, sessionId) {
      if (sees !== undefined) {
        // They may only have moved the cursor over it.
        yield* seen.mark(sees);
        return yield* PubSub.publish(returned, undefined);
      }
      const now = yield* Clock.currentTimeMillis;
      const wasOn = used.computer > used.phone ? "computer" : "phone";
      used[on] = now;
      if (on === "computer") used.window = window;
      else yield* usePhone((device) => device.sessionId === sessionId);
      if (wasOn !== on) yield* PubSub.publish(returned, undefined);
    },
  );

  let token: { readonly value: string; readonly until: number } | undefined;
  const readToken = Effect.fn("DirectPush.readToken")(function* ({
    tokenCommand,
  }: DirectPushConfig) {
    const now = yield* Clock.currentTimeMillis;
    if (token !== undefined && token.until > now) return token.value;
    const [command, ...args] = tokenCommand;
    const { stdout, code } = yield* processes.run({
      command,
      args,
      timeout: "20 seconds",
      maxOutputBytes: 10_000,
    });
    const value = stdout.trim();
    // What it printed instead is not logged, since it handles a key.
    if (code !== 0 || !TOKEN.test(value)) return yield* new PushTokenError({ exitCode: code });
    token = { value, until: now + TOKEN_LASTS_MS };
    return value;
  });

  /** What waits for the user in Notifications now, with the chats it is in. */
  const readOpen = Effect.fn("DirectPush.readOpen")(function* (now: string) {
    const records = yield* topicProjects.records;
    const sent = yield* chats.sent;
    const allGroups = (yield* groups.enabled) ? yield* groups.groups : [];
    const states = yield* Effect.forEach(records, ({ slug }) =>
      topicProjects.workDone(slug).pipe(Effect.orElseSucceed(() => NO_WORK_DONE)),
    );
    const waiting = yield* readOpenCards(threads, workflows, {
      states: yield* chats.cards,
      sent: [sent, ...states],
      projects: records,
      now,
      withText: false,
    });
    const threadIds = new Set<ThreadId>([
      ...[sent, ...states].flatMap(({ entries }) =>
        entries.flatMap(({ settledAt, threadId }) => (settledAt === undefined ? [threadId] : [])),
      ),
      ...allGroups.flatMap(({ mentions, threadId }) => (mentions.length === 0 ? [] : [threadId])),
    ]);
    const named =
      threadIds.size === 0
        ? []
        : (yield* threads.getShellSnapshot({ threadIds: [...threadIds] })).threads;
    const shells = new Map([...waiting.shells, ...named].map((shell) => [shell.id, shell]));
    const open = openPushAlerts(
      {
        chats: sent,
        projects: states,
        groups: allGroups.flatMap(mentionRows),
        cards: waiting.cards,
        waits: waiting.waits,
        shells,
      },
      now,
    );
    const seenKeys = new Set(
      (yield* Ref.get(state)).told.flatMap(({ key, isSeen: known }) => (known ? [key] : [])),
    );
    // To open a chat is not to see what is further up in it, so a visit says nothing.
    const isSeen = ({ key, threadId, seenAs, at }: PushAlert) =>
      seenKeys.has(key) || seen.at(threadId, seenAs) >= Date.parse(at);
    const placeOf = Effect.fnUntraced(function* ({ threadId, place, isPrivate }: PushAlert) {
      if (place !== undefined || isPrivate === true) return place;
      const shell = shells.get(threadId);
      if (shell === undefined) return undefined;
      const project = yield* projectNameOf(threads, records, shell);
      if (project !== undefined) return project;
      return Option.getOrUndefined(yield* projects.getById(shell.projectId))?.title;
    });
    /** What a group's alert still stands for, with where each is from. */
    const left = (told: ReadonlyArray<Told>, group: string) =>
      Effect.forEach(
        told.flatMap((one) => {
          const alert = groupOf(one) === group ? open.alerts.get(one.key) : undefined;
          return alert === undefined || isSeen(alert) ? [] : [alert];
        }),
        (alert) =>
          Effect.map(placeOf(alert), (place) =>
            place === undefined ? alert : { ...alert, place },
          ),
      );
    const nextAt = [open.nextAt, waiting.nextAt].filter((at) => at !== undefined).toSorted()[0];
    return { alerts: open.alerts, nextAt, isSeen, left, placeOf };
  });

  const send = (
    config: DirectPushConfig,
    device: Device,
    authorization: string,
    headers: Readonly<Record<string, string>>,
    payload: unknown,
  ) =>
    sendToApple({
      origin: config.origin ?? APPLE_PUSH[device.service],
      token: device.token,
      headers: { authorization, "apns-topic": device.topic ?? config.topic, ...headers },
      payload,
    });

  const forgetDevices = (isMeant: (device: Device) => boolean) =>
    change((current) =>
      // One after the other, since the last one on a phone has nobody to leave its alerts to.
      current.devices.filter(isMeant).reduce(withoutDevice, current),
    );

  const summaryId = alertIdOf(`${environmentId}:${SUMMARY}`);
  /**
   * What the phone knows an alert by. The one for everything carries its server's name, since a
   * phone has one of each server. One that is out from before keeps the id it has there.
   */
  const alertIdIn = ({ out }: State, group: string) => {
    const known = out.find((one) => one.group === group);
    return known === undefined && group === SUMMARY ? summaryId : (known?.id ?? alertIdOf(group));
  };

  let failures = 0;
  let tryAgainAt = 0;

  const alertPayload = (
    alertId: string,
    group: string,
    text: AlertText,
    alerts: ReadonlyArray<PushAlert>,
    isLoud: boolean,
  ) => {
    const [first] = mostUrgentFirst(alerts);
    const takesReply = group !== SUMMARY && first?.messageId !== undefined;
    return {
      aps: {
        alert: { title: text.title, ...(text.body === undefined ? {} : { body: text.body }) },
        ...(isLoud ? { sound: "default" } : { "interruption-level": "passive" }),
        ...(takesReply ? { category: PUSH_REPLY_CATEGORY } : {}),
      },
      // What Expo gives the app of a notification.
      body: {
        environmentId,
        alertId,
        ...(group === SUMMARY || first === undefined || first.hasNoChat === true
          ? { opens: "notifications" }
          : {
              threadId: first.threadId,
              ...(first.messageId === undefined ? {} : { messageId: first.messageId }),
            }),
      },
    };
  };

  const alertHeaders = (alertId: string, isLoud: boolean, now: number) => ({
    "apns-push-type": "alert",
    "apns-priority": isLoud ? "10" : "5",
    "apns-collapse-id": alertId,
    "apns-expiration": String(Math.floor((now + DAY_MS) / 1_000)),
  });

  /** For what makes no sound. That the app is gone matters where another one can take over. */
  const sendQuietly = Effect.fnUntraced(function* (
    ...[config, device, ...rest]: Parameters<typeof send>
  ) {
    const outcome = yield* send(config, device, ...rest);
    if (isGone(outcome)) {
      yield* change((current) => {
        const known = current.devices.find(
          ({ id, token }) => id === device.id && token === device.token,
        );
        return known !== undefined && current.devices.filter(isSamePhone(known)).length > 1
          ? withoutDevice(current, known)
          : current;
      });
    }
    return outcome;
  });

  const dismiss = (
    config: DirectPushConfig,
    devices: ReadonlyArray<Device>,
    authorization: string,
    alertIds: ReadonlyArray<string>,
  ) =>
    Effect.forEach(devices, (device) =>
      sendQuietly(
        config,
        device,
        authorization,
        { "apns-push-type": "background", "apns-priority": "5" },
        { aps: { "content-available": 1 }, dismiss: alertIds },
      ),
    );

  let clearAgainAt = 0;
  /** Takes the number off the icon of an app whose alerts now go to another one on its phone. */
  const clearQuiet = Effect.fn("DirectPush.clearQuiet")(function* (config: DirectPushConfig) {
    const current = yield* Ref.get(state);
    const devices = reachable(config, current);
    const isBest = (device: Device) =>
      bestOf(config, devices.filter(isSamePhone(device)))?.id === device.id;
    const cleared = new Set<string>();
    const at = yield* Clock.currentTimeMillis;
    for (const device of clearAgainAt > at ? [] : devices) {
      if (isBest(device) || device.isQuiet === true) continue;
      clearAgainAt = at + LOOK_AGAIN_MS;
      const outcome = yield* sendQuietly(
        config,
        device,
        `bearer ${yield* readToken(config)}`,
        { "apns-push-type": "alert", "apns-priority": "5" },
        { aps: { badge: 0 } },
      );
      if (outcome.type === "answered" && outcome.status === 200) cleared.add(device.id);
    }
    const isBack = (device: Device) => device.isQuiet === true && isBest(device);
    if (cleared.size === 0 && !devices.some(isBack)) return;
    yield* change(({ devices: known, ...rest }) => ({
      ...rest,
      devices: known.map(({ isQuiet, ...device }) =>
        cleared.has(device.id) || (isQuiet === true && !isBest(device))
          ? { ...device, isQuiet: true }
          : device,
      ),
    }));
  });

  /** False when Apple or the key is out of reach, which holds up every other alert as well. */
  const deliver = Effect.fn("DirectPush.deliver")(function* (
    config: DirectPushConfig,
    group: string,
    alerts: ReadonlyArray<PushAlert>,
  ) {
    const authorization = `bearer ${yield* readToken(config)}`;
    const owedIn = ({ told }: State) =>
      told.filter((one) => one.group === group && one.to.length > 0);
    const isLoud = owedIn(yield* Ref.get(state)).some((one) => one.isLoud === true);
    const text = alertText(alerts, group);
    /** The apps that did not take it, and those of them that may on another try. */
    const refused = new Set<string>();
    const later = new Set<string>();
    const keys = new Set<string>();
    while (true) {
      const before = yield* Ref.get(state);
      const owed = owedIn(before);
      const [next] = owed.flatMap(({ to }) => to);
      if (next === undefined) break;
      for (const { key } of owed) keys.add(key);
      /** The apps on its phone, also if they say so only while Apple answers. */
      const apps = [next, ...idsOf(appsWith(before.devices, [next]))];
      const receiverIn = (current: State) =>
        receiverOf(
          config,
          appsWith(reachable(config, current), apps).filter(({ id }) => !refused.has(id)),
          owed,
        );
      const receiver = receiverIn(before);
      const at = yield* Clock.currentTimeMillis;
      const out = before.out.find((one) => one.group === group);
      /** Where the phone has earlier word on it. */
      const earlier = out?.on?.filter((id) => apps.includes(id)) ?? [];
      const alertId = alertIdIn(before, group);
      /** Who on this phone has the newest word, now that it is known. */
      const setOwners = (current: State, owners: ReadonlyArray<string>) => ({
        ...current,
        out: current.out.map((one) =>
          one.group === group
            ? { ...one, on: [...(one.on ?? []).filter((id) => !apps.includes(id)), ...owners] }
            : one,
        ),
      });
      // Written down first: after a restart in between, the user must not be alerted again.
      yield* change((current) => ({
        ...current,
        told: current.told.map((one) =>
          one.group === group ? { ...one, to: one.to.filter((id) => !apps.includes(id)) } : one,
        ),
        out: [
          ...current.out.filter((one) => one.group !== group),
          {
            group,
            ...text,
            loudAt: isLoud ? at : (out?.loudAt ?? 0),
            isStuck: alerts.some(({ urgency }) => urgency !== "news"),
            ...(alertId === alertIdOf(group) ? {} : { id: alertId }),
            on: [
              ...(out?.on ?? []).filter((id) => !apps.includes(id)),
              ...(receiver === undefined ? earlier : [receiver.id]),
            ],
          },
        ],
      }));
      /** The last phone is gone, and did not get it. The next one is told. */
      const isLeftOver = Effect.gen(function* () {
        if (reachable(config, yield* Ref.get(state)).length > 0) return false;
        yield* change((current) => ({
          ...current,
          told: current.told.map((one) => (keys.has(one.key) ? { ...one, to: [next] } : one)),
        }));
        return true;
      });
      // Read last, because the phone can get a new token while that is written.
      const device = (yield* Ref.get(state)).devices.find(({ id }) => id === receiver?.id);
      if (device === undefined) {
        if (yield* isLeftOver) return true;
        continue;
      }
      const outcome = yield* send(
        config,
        device,
        authorization,
        alertHeaders(alertId, isLoud, at),
        alertPayload(alertId, group, text, alerts, isLoud),
      );
      const isTaken = outcome.type === "answered" && outcome.status === 200;
      yield* Effect[isTaken ? "logInfo" : "logWarning"]("Sent an alert to a phone", {
        alertId,
        app: device.topic ?? config.topic,
        isLoud,
        ...outcome,
      });
      const isUnknown = outcome.type === "unknown";
      if (!isTaken && !isUnknown) {
        yield* change((current) =>
          setOwners(
            current,
            earlier.filter((id) => current.devices.some((one) => one.id === id)),
          ),
        );
      }
      const tellAgain = change((current) => {
        const ids = idsOf(appsWith(current.devices, apps));
        return {
          ...current,
          told: current.told.map((one) =>
            keys.has(one.key)
              ? {
                  ...one,
                  to: [...new Set([...one.to, ...ids])],
                  ...(isUnknown ? { unsure: [...(one.unsure ?? []), device.id] } : {}),
                }
              : one,
          ),
        };
      });
      const known = (yield* Ref.get(state)).devices.find(({ id }) => id === device.id);
      const isMoved = known !== undefined && known.token !== device.token;
      /** Another app of the phone could not take it now, but may on the next try. */
      const isKeptBack = appsWith((yield* Ref.get(state)).devices, apps).some(
        ({ id }) => id !== device.id && later.has(id),
      );
      if (isGone(outcome) && known !== undefined && !isMoved) {
        refused.add(device.id);
        const isPassedOn = receiverIn(yield* Ref.get(state)) !== undefined;
        const hasOtherPhone = (yield* Ref.get(state)).devices.some(
          (other) => !isSamePhone(known)(other),
        );
        // First, so that it stays as loud for the app or the phone that takes over.
        if (isPassedOn || isKeptBack || hasOtherPhone) yield* tellAgain;
        yield* change((current) => withoutDevice(current, known));
        if (yield* isLeftOver) return true;
        if (isPassedOn || !isKeptBack) continue;
        token = undefined;
        return false;
      }
      // The app was taken off the server meanwhile, or Apple does not take it for this one.
      if (known === undefined || (isRefused(outcome) && !isMoved)) {
        refused.add(device.id);
        if (!isTaken && !isUnknown && (yield* isLeftOver)) return true;
        if (canTryAgain(outcome)) later.add(device.id);
        if (receiverIn(yield* Ref.get(state)) !== undefined) {
          yield* tellAgain;
          continue;
        }
      }
      if (isTaken) {
        const others = appsWith(reachable(config, yield* Ref.get(state)), apps).filter(
          ({ id }) => id !== device.id && earlier.includes(id),
        );
        yield* dismiss(config, others, authorization, [alertId]);
      }
      // A question must not get lost, and coming again it only takes the place of the first one.
      const mayBeLost = owed.some(
        ({ key, to, unsure = [] }) =>
          to.includes(next) &&
          alerts.some((alert) => alert.key === key && alert.urgency !== "news") &&
          (isUnknown ? !unsure.includes(device.id) : isTaken && isMoved),
      );
      const isNowhere = known === undefined || (!isTaken && !isUnknown);
      if (isGone(outcome) || canTryAgain(outcome) || (isKeptBack && isNowhere) || mayBeLost) {
        if (isKeptBack || (outcome.type === "answered" && outcome.status === 403)) {
          token = undefined;
        }
        yield* tellAgain;
        return false;
      }
    }
    if (isLoud) {
      const at = yield* Clock.currentTimeMillis;
      yield* change((current) => ({
        ...current,
        sounds: [...current.sounds, at].slice(-SOUNDS_KEPT),
      }));
    }
    return true;
  });

  /** Changes or removes what the phones show, without a sound. One that misses it hears of it later. */
  const tidy = Effect.fn("DirectPush.tidy")(function* (
    config: DirectPushConfig,
    /** By the id on the phone. */
    done: ReadonlyArray<string>,
    changed: ReadonlyArray<{ readonly group: string; readonly alerts: ReadonlyArray<PushAlert> }>,
  ) {
    const authorization = `bearer ${yield* readToken(config)}`;
    const current = yield* Ref.get(state);
    const devices = reachable(config, current);
    for (const device of devices) {
      if (done.length > 0) yield* dismiss(config, [device], authorization, done);
      const apps = devices.filter(isSamePhone(device));
      for (const { group, alerts } of changed) {
        const on = current.out.find((one) => one.group === group)?.on;
        const owner = apps.find(({ id }) => on?.includes(id)) ?? bestOf(config, apps);
        if (owner !== device) continue;
        const alertId = alertIdIn(current, group);
        const at = yield* Clock.currentTimeMillis;
        yield* sendQuietly(
          config,
          device,
          authorization,
          alertHeaders(alertId, false, at),
          alertPayload(alertId, group, alertText(alerts, group), alerts, false),
        );
      }
    }
  });

  /** Why each of them waits, as last logged. */
  const held = new Map<string, string>();
  const explain = Effect.fnUntraced(function* (plan: Plan, current: State) {
    const say = (alert: PushAlert, decision: string, why: string, more: object = {}) =>
      Effect.logInfo("Phone alert decision", {
        decision,
        why,
        about: alert.about,
        threadId: alert.threadId,
        urgency: alert.urgency,
        cameAt: alert.at,
        ...more,
      });
    for (const { alert, group, isLoud, why } of plan.tell) {
      yield* say(alert, isLoud ? "alert" : "alert without a sound", why, {
        alertId: alertIdIn(current, group),
      });
    }
    for (const { alert, why } of plan.drop) yield* say(alert, "no alert", why);
    for (const group of plan.merge) {
      yield* Effect.logInfo("Phone alert decision", {
        decision: "becomes part of the one for all",
        why: "others piled up right after it",
        alertId: alertIdIn(current, group),
      });
    }
    for (const { alert, why, until } of plan.hold) {
      if (held.get(alert.key) === why) continue;
      yield* say(alert, "wait", why, { until: DateTime.formatIso(DateTime.makeUnsafe(until)) });
    }
    held.clear();
    for (const { alert, why } of plan.hold) held.set(alert.key, why);
  });

  const sendDue: DirectPush["Service"]["sendDue"] = Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    const config = Option.getOrUndefined(yield* readConfig);
    if (config === undefined) return at + LOOK_AGAIN_MS;
    const allowed = new Set((yield* auth.listSessions()).map(({ sessionId }) => sessionId));
    yield* forgetDevices(({ sessionId }) => !allowed.has(sessionId));

    const now = DateTime.formatIso(DateTime.makeUnsafe(at));
    const { alerts, nextAt, isSeen, left, placeOf } = yield* readOpen(now);
    // These were dropped because their chat had been opened, which may have shown them to nobody.
    // What still waits for an answer is decided again. News is not, since they may have read it.
    const wasDropped = ({ key, why }: Told) =>
      why === "seen in its chat" && (alerts.get(key)?.urgency ?? "news") !== "news";
    if ((yield* Ref.get(state)).told.some(wasDropped)) {
      yield* change((current) => ({
        ...current,
        told: current.told.filter((one) => !wasDropped(one)),
      }));
    }
    const current = yield* Ref.get(state);
    const { told, out, sounds } = current;
    const devices = reachable(config, current);
    const apps = inUse({ ...current, devices });
    /** Since its first app, so that a second one loses nothing that was still to be told. */
    const since = apps.map((app) => app.since).toSorted()[0] ?? current.since;
    const known = new Set(told.map(({ key }) => key));
    const latest = new Map<string, string>();
    for (const one of told) {
      if ((latest.get(one.about) ?? "") < one.at) latest.set(one.about, one.at);
    }
    const isLatest = ({ about, at: since }: Pick<Told, "about" | "at">) =>
      (latest.get(about) ?? "") <= since;
    const unknown = [...alerts.values()].filter(({ key }) => !known.has(key));
    const fresh = unknown.filter(isLatest);
    const { phoneQuietHours } = yield* settings.getSettings;
    const input: PlanInput = {
      fresh,
      out,
      sounds,
      startedAt,
      toldAt: new Map(told.map(({ about, toldAt = 0 }) => [about, toldAt])),
      computerAt: used.window === "" ? 0 : used.computer,
      phoneAt: used.phone,
      offered,
      phone: {
        timeZone: apps.at(-1)?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        quiet: phoneQuietHours,
        since: since === undefined ? startedAt : Date.parse(since),
      },
      isSeen,
      now: at,
    };
    const planned = yield* Effect.sync(() => planAlerts(input)).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Could not decide what to alert phones to, so they get all of it", {
          cause,
        }).pipe(
          Effect.as<Plan>({
            offer: [],
            tell: fresh.map((alert) => ({
              alert,
              group: alert.threadId,
              isLoud: true,
              why: "the decision failed",
            })),
            drop: [],
            hold: [],
            merge: [],
          }),
        ),
      ),
    );
    const plan: Plan = {
      ...planned,
      // Without a phone it waits for one, as long as no window shows it.
      tell: apps.length === 0 ? [] : planned.tell,
      drop: [
        ...planned.drop,
        ...unknown
          .filter((alert) => !isLatest(alert))
          .map((alert) => ({ alert, why: "newer word on it was told already" })),
      ],
    };
    yield* explain(plan, current);
    for (const [key, { window }] of offered) {
      const alert = alerts.get(key);
      if (alert !== undefined && !isSeen(alert)) continue;
      offered.delete(key);
      yield* PubSub.publish(offers, { window, event: openIn(window) });
    }
    for (const alert of plan.offer) {
      offered.set(alert.key, { at, isShown: false, window: used.window });
      const { threadId, messageId } = alert;
      const place = yield* placeOf(alert);
      yield* PubSub.publish(offers, {
        window: used.window,
        event: {
          type: "offer",
          key: alert.key,
          ...alertText([place === undefined ? alert : { ...alert, place }], threadId),
          needsUser: alert.urgency !== "news",
          ...(alert.hasNoChat === true ? {} : { threadId }),
          ...(messageId === undefined ? {} : { messageId }),
        },
      });
    }

    const decided = [
      ...plan.drop.map(({ alert, why }): Told => ({
        key: alert.key,
        about: alert.about,
        at: alert.at,
        to: [],
        toldAt: at,
        why,
      })),
      ...plan.tell.map(({ alert, group, isLoud, why }): Told => ({
        key: alert.key,
        about: alert.about,
        at: alert.at,
        to: idsOf(apps),
        group,
        isLoud,
        toldAt: at,
        why,
      })),
    ];
    const kept = [...told, ...decided].flatMap((known): ReadonlyArray<Told> => {
      // Its own alert is done with then, and leaves the phone.
      const one = plan.merge.includes(groupOf(known)) ? { ...known, group: SUMMARY } : known;
      const alert = alerts.get(one.key);
      if (alert === undefined && Date.parse(one.at) < at - FORGET_AFTER_MS) return [];
      if (alert !== undefined && one.isSeen !== true && isSeen(alert)) {
        return [{ ...one, to: [], isSeen: true }];
      }
      if (one.to.length === 0) return [one];
      if (alert === undefined) return [{ ...one, to: [] }];
      // It waits for the next phone.
      if (apps.length === 0) return [one];
      const to = one.to.filter((id) =>
        appsWith(current.devices, [id]).some((device) => apps.includes(device)),
      );
      if (to.length === one.to.length) return [one];
      // They went on with another phone before this one could be told.
      return [{ ...one, to: to.length > 0 ? to : idsOf(apps) }];
    });
    if (kept.length !== told.length || kept.some((one, index) => one !== told[index])) {
      yield* change((current) => ({ ...current, told: kept }));
    }

    const owed = new Set(
      apps.length === 0
        ? []
        : kept.flatMap(({ group, to }) => (group !== undefined && to.length > 0 ? [group] : [])),
    );
    const done: Array<string> = [];
    const changed: Array<{ readonly group: string; readonly alerts: ReadonlyArray<PushAlert> }> =
      [];
    for (const one of out) {
      if (owed.has(one.group)) continue;
      const rest = yield* left(kept, one.group);
      const text = alertText(rest, one.group);
      if (rest.length === 0) done.push(one.group);
      else if (text.title !== one.title || text.body !== one.body) {
        changed.push({ group: one.group, alerts: rest });
      }
    }
    const nexts = [
      at + LOOK_AGAIN_MS,
      ...(nextAt === undefined ? [] : [Date.parse(nextAt)]),
      ...plan.hold.map(({ until }) => until),
    ];
    const next = Math.max(at, Math.min(...nexts));
    const isIdle = owed.size + done.length + changed.length === 0;
    if (tryAgainAt > at) return isIdle ? next : Math.min(next, tryAgainAt);
    if (isIdle) {
      yield* clearQuiet(config).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not clear the number of an app that went quiet", { cause }),
        ),
      );
      return next;
    }
    const isThrough = yield* Effect.gen(function* () {
      for (const group of owed) {
        if (!(yield* deliver(config, group, yield* left(kept, group)))) return false;
      }
      if (done.length + changed.length > 0) {
        const sentAs = yield* Ref.get(state);
        const doneIds = done.map((group) => alertIdIn(sentAs, group));
        yield* change((current) => ({
          ...current,
          out: current.out.flatMap((one) => {
            const { body: _, ...rest } = one;
            const change = changed.find(({ group }) => group === one.group);
            if (change !== undefined) {
              return [{ ...rest, ...alertText(change.alerts, one.group) }];
            }
            return done.includes(one.group) ? [] : [one];
          }),
        }));
        yield* tidy(config, doneIds, changed);
      }
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not send alerts to phones", { cause }).pipe(Effect.as(false)),
      ),
    );
    if (isThrough) {
      failures = 0;
      // An app turned out to be gone, and the other one has yet to tell what was only on that one.
      const isLeft = (yield* Ref.get(state)).told.some(
        ({ group, to }) => group !== undefined && to.length > 0,
      );
      return isLeft ? at : next;
    }
    tryAgainAt = at + (RETRY_MS[failures] ?? LOOK_AGAIN_MS * 2);
    failures += 1;
    return Math.min(next, tryAgainAt);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not look for what phones have to be alerted to", { cause }).pipe(
        Effect.andThen(Clock.currentTimeMillis),
        Effect.map((at) => at + LOOK_AGAIN_MS),
      ),
    ),
  );

  return DirectPush.of({
    register: Effect.fn("DirectPush.register")(function* (sessionId, device) {
      const config = yield* readConfig;
      const { bundleId, phone } = device;
      if (Option.isNone(config) || !topicsOf(config.value).includes(bundleId)) {
        return { registered: false, dismiss: [] };
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const { token: deviceToken, service, timeZone } = device;
      yield* change((current) => {
        const isSame = (known: Device) =>
          known.token === deviceToken || known.sessionId === sessionId;
        const known = current.devices.find(isSame);
        const id = known?.id ?? alertIdOf(deviceToken);
        const name = phone ?? known?.phone;
        const self = { id, ...(name === undefined ? {} : { phone: name }) };
        const others = current.devices.filter((one) => !isSame(one) && isSamePhone(self)(one));
        /** A phone that takes the place of another one still gets what that one was not told. */
        const since = current.devices.map((one) => one.since).toSorted()[0] ?? current.since ?? now;
        /** The phone is in one place, whichever of its apps says so. */
        const shared = timeZone === undefined ? {} : { timeZone };
        const next: Device = {
          ...(known?.timeZone === undefined ? {} : { timeZone: known.timeZone }),
          ...(known?.isQuiet === undefined ? {} : { isQuiet: known.isQuiet }),
          ...shared,
          ...self,
          sessionId,
          token: deviceToken,
          service,
          topic: bundleId,
          since: known?.since ?? since,
        };
        const isUpToDate = (one: Device) => Equal.equals(one, { ...one, ...shared });
        const devices = others.every(isUpToDate)
          ? current.devices
          : current.devices.map((one) => (others.includes(one) ? { ...one, ...shared } : one));
        if (known !== undefined && Equal.equals(known, next)) {
          return devices === current.devices ? current : { ...current, devices };
        }
        return {
          ...current,
          ...(known === undefined ? { phone: phoneOf(next) } : {}),
          devices: [...devices.filter((other) => !isSame(other)), next],
        };
      });
      yield* PubSub.publish(returned, undefined);
      if (device.shown.length === 0) return { registered: true, dismiss: [] };
      yield* Effect.logInfo("A phone shows these alerts", { alertIds: device.shown });
      const { alerts, isSeen } = yield* readOpen(now).pipe(Effect.orDie);
      const current = yield* Ref.get(state);
      const self = current.devices.find((known) => known.token === deviceToken);
      const others = self === undefined ? [] : current.devices.filter(isSamePhone(self));
      /** Newer word on it went to the other app, and this one missed that. */
      const isElsewhere = (group: string) => {
        const on = current.out.find((one) => one.group === group)?.on ?? [];
        return (
          self !== undefined && !on.includes(self.id) && others.some(({ id }) => on.includes(id))
        );
      };
      const open = new Set(
        current.told.flatMap((one) => {
          const alert = alerts.get(one.key);
          return alert === undefined || isSeen(alert) || isElsewhere(groupOf(one))
            ? []
            : [alertIdIn(current, groupOf(one))];
        }),
      );
      return { registered: true, dismiss: device.shown.filter((id) => !open.has(id)) };
    }),
    forget: Effect.fn("DirectPush.forget")((sessionId) =>
      forgetDevices((device) => device.sessionId === sessionId),
    ),
    userIsThere,
    offers: (window) =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(offers), (events) =>
          Stream.fromSubscription(events).pipe(
            Stream.filter((offer) => offer.window === window),
            Stream.map(({ event }) => event),
            Stream.prepend([openIn(window)]),
          ),
        ),
      ),
    take: Effect.fn("DirectPush.take")(function* ({ window, key }) {
      const offer = offered.get(key);
      const isLate = (yield* Clock.currentTimeMillis) >= (offer?.at ?? 0) + ANSWERS_WITHIN;
      if (offer?.window !== window || offer.isShown || isLate) return false;
      offered.set(key, { ...offer, isShown: true });
      return true;
    }),
    returns: Stream.fromPubSub(returned),
    sendDue,
  });
});

/** What can bring a card or end one, and the end of a turn. The rest comes from the stores. */
const MATTERS = new Set([
  "run.updated",
  "thread.visited",
  "thread.visit-recorded",
  "runtime-request.updated",
  "thread.settled",
  "thread.unsettled",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
]);

/** A chat began to wait for something the user does. When it ends, a turn begins. */
const asksForAction = (event: OrchestrationV2DomainEvent) =>
  event.type === "provider-thread.updated" &&
  (event.payload.pendingBackgroundTasks ?? []).some((task) => task.needsUserAction === true);

export const layer = Layer.effect(DirectPush, make).pipe(Layer.provide(SeenMessages.layer));

/** Looks whenever something changed, and by itself when something is due. */
export const layerReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    const push = yield* DirectPush;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const chats = yield* ChatNotificationStore.ChatNotificationStore;
    const topicProjects = yield* TopicProjectStore.TopicProjectStore;
    const groups = yield* AgentGroupStore.AgentGroupStore;
    const workflows = yield* Workflows.Workflows;
    const settings = yield* ServerSettings.ServerSettingsService;
    const changed = yield* Queue.sliding<void>(1);
    const news = Stream.mergeAll(
      [
        chats.changes,
        Stream.map(topicProjects.changes, () => undefined),
        groups.changes,
        push.returns,
        settings.streamChanges.pipe(
          Stream.map(({ phoneQuietHours }) => JSON.stringify(phoneQuietHours)),
          Stream.changes,
          Stream.map(() => undefined),
        ),
        Stream.map(workflows.counts, () => undefined),
        threads.streamReactorEvents("lifecycle").pipe(
          Stream.filter((event) => MATTERS.has(event.type) || asksForAction(event)),
          Stream.map(() => undefined),
          Stream.catchCause((cause) =>
            Stream.fromEffect(Effect.logWarning("Phones hear of cards late", { cause })),
          ),
        ),
      ],
      { concurrency: "unbounded" },
    );
    yield* forkParked(Stream.runForEach(news, () => Queue.offer(changed, undefined)));
    yield* forkParked(
      Effect.gen(function* () {
        const next = yield* push.sendDue;
        const inMs = Math.max(0, next - (yield* Clock.currentTimeMillis));
        yield* Queue.take(changed).pipe(Effect.timeoutOption(inMs));
        yield* Effect.sleep(SETTLE_DOWN);
      }).pipe(Effect.forever, Effect.delay(HEAR_CLIENTS)),
    );
  }),
);
