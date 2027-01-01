import type { QuietHours } from "@t3tools/contracts/quietHours";
import type { NotificationNeed } from "@t3tools/contracts/notificationNeed";

import { CARD_TITLES, type PushAlert } from "./pushAlerts.ts";

const MINUTE = 60_000;
/** A client that shows the chat says within this time that the user sees it there. */
const SEEN_WITHIN = 6_000;
/**
 * After the last click, key or scroll in a window the phone takes over what it showed. Whoever goes
 * on at a computer mostly does so sooner, and whoever takes the phone instead needs longer.
 */
const NEWS_STAYS = 3 * MINUTE;
/** With what waits for the user an agent may stand still. */
const NEEDS_STAYS = MINUTE;
/** A window that does not say by then that it shows it is asleep, closed, hidden or out of reach. */
export const ANSWERS_WITHIN = 5_000;
/** Up at night with T3 Code open is not asleep. */
const AWAKE = 10 * MINUTE;
/** Further news of a chat changes its alert without a sound. */
const NEWS_AGAIN = 10 * MINUTE;
/** News of other chats right after that shows without a sound. */
const NEWS_APART = 5 * MINUTE;
/** A second question right after the first is mostly the same matter. */
const STUCK_AGAIN = 2 * MINUTE;
/**
 * What comes from other chats so soon after a sound mostly belongs together, as when many agents
 * ask again at once. It waits that long and then comes as one.
 */
const BURST = MINUTE;
/** The same once it did, so that a longer burst makes a sound every few minutes at most. */
const SUMMARY_BURST = 2 * MINUTE;
/** What still counts as part of it by then. */
const BURST_LASTS = SUMMARY_BURST + MINUTE;
/** Nobody who left this many unanswered wants another one for news. */
const MAX_UNANSWERED = 3;
/** From here on it is a pile, whatever let it build up. */
const PILE = 3;
/** What came in at night is told as one until this long after it. */
const MORNING = 2 * 60 * MINUTE;
/** What could not be told for a day is in Notifications anyway. */
const TOO_OLD = 24 * 60 * MINUTE;

export const SUMMARY = "summary";

/** An alert as a phone has it. */
export interface OutAlert {
  readonly group: string;
  readonly title: string;
  readonly body?: string | undefined;
  /** When it last made a sound. */
  readonly loudAt: number;
  readonly isStuck: boolean;
}

export interface Offered {
  readonly at: number;
  readonly isShown: boolean;
}

export interface PlanInput {
  /** What waits in Notifications and no decision was made about. */
  readonly fresh: ReadonlyArray<PushAlert>;
  readonly out: ReadonlyArray<OutAlert>;
  /** When each sound was made, as far as it matters. */
  readonly sounds: ReadonlyArray<number>;
  /** Whether the user answered those from before a restart is not known. */
  readonly startedAt: number;
  /** The things a problem at night was told of, and when. */
  readonly toldAt: ReadonlyMap<string, number>;
  /** When the user last did something in a window that can be asked to show an alert. */
  readonly computerAt: number;
  readonly phoneAt: number;
  /** What a window was asked to show, by the alert's key. */
  readonly offered: ReadonlyMap<string, Offered>;
  readonly phone: {
    readonly timeZone: string;
    readonly quiet: QuietHours | null;
    readonly since: number;
  };
  /** The user had the message itself in front of them. */
  readonly isSeen: (alert: PushAlert) => boolean;
  readonly now: number;
}

export interface Tell {
  readonly alert: PushAlert;
  /** What it shares its alert with: its chat, or everything that piled up. */
  readonly group: string;
  readonly isLoud: boolean;
  readonly why: string;
}

export interface Plan {
  /** For the window the user is in. The phone hears of it only if that does not work out. */
  readonly offer: ReadonlyArray<PushAlert>;
  readonly tell: ReadonlyArray<Tell>;
  /** Decided for good that the phone stays quiet. */
  readonly drop: ReadonlyArray<{ readonly alert: PushAlert; readonly why: string }>;
  readonly hold: ReadonlyArray<{
    readonly alert: PushAlert;
    readonly why: string;
    readonly until: number;
  }>;
  /** The groups whose alerts became part of the one for everything that piled up. */
  readonly merge: ReadonlyArray<string>;
}

const minutesOf = (time: string) => {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

/** The quiet hours around `now`, or the last ones. Null without any, or where the zone is unknown. */
function quietHours(
  phone: PlanInput["phone"],
  now: number,
): { readonly isNow: boolean; readonly endsAt: number } | null {
  const { quiet } = phone;
  if (quiet === null || quiet.from === quiet.to) return null;
  let local: number;
  try {
    local = minutesOf(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: phone.timeZone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(now),
    );
  } catch {
    // Better one alert at night than none by day.
    return null;
  }
  const day = 24 * 60;
  const [from, to] = [minutesOf(quiet.from), minutesOf(quiet.to)];
  const isNow = (local - from + day) % day < (to - from + day) % day;
  const minute = Math.floor(now / MINUTE) * MINUTE;
  const toEnd = isNow ? (to - local + day) % day : -((local - to + day) % day);
  return { isNow, endsAt: minute + toEnd * MINUTE };
}

/** Which device is told of what, and when. Everything it says about the user is a guess that errs on telling. */
export function planAlerts(input: PlanInput): Plan {
  const { now, computerAt, phoneAt, phone } = input;
  const offer: Array<PushAlert> = [];
  const tell: Array<Tell> = [];
  const drop: Array<Plan["drop"][number]> = [];
  const hold: Array<Plan["hold"][number]> = [];
  const ready: Array<{ readonly alert: PushAlert; readonly why: string }> = [];
  const quiet = quietHours(phone, now);
  const lastActive = Math.max(computerAt, phoneAt);
  const isNight = quiet !== null && quiet.isNow && now - lastActive >= AWAKE;
  const nightStart = quiet?.isNow === true ? quiet.endsAt - TOO_OLD : 0;

  for (const alert of input.fresh) {
    const cameAt = Date.parse(alert.at);
    const offered = input.offered.get(alert.key);
    const leavesAt = computerAt + (alert.urgency === "news" ? NEWS_STAYS : NEEDS_STAYS);
    const isThere = computerAt > phoneAt && now < leavesAt;
    if (input.isSeen(alert)) drop.push({ alert, why: "seen on screen" });
    else if (cameAt < phone.since) drop.push({ alert, why: "came before the phone was set up" });
    else if (cameAt < now - TOO_OLD) drop.push({ alert, why: "older than a day" });
    else if (offered?.isShown === true && isThere) {
      hold.push({ alert, why: "shown at the computer", until: leavesAt });
    } else if (offered === undefined && isThere) {
      offer.push(alert);
      hold.push({ alert, why: "offered to the computer", until: now + ANSWERS_WITHIN });
    } else if (offered?.isShown === false && now < offered.at + ANSWERS_WITHIN) {
      hold.push({ alert, why: "offered to the computer", until: offered.at + ANSWERS_WITHIN });
    } else if (now < cameAt + SEEN_WITHIN) {
      hold.push({ alert, why: "may be seen this moment", until: cameAt + SEEN_WITHIN });
    } else if (
      isNight &&
      !(alert.urgency === "now" && (input.toldAt.get(alert.about) ?? 0) < nightStart)
    ) {
      hold.push({ alert, why: "night", until: quiet.endsAt });
    } else if (isNight) ready.push({ alert, why: "a problem that cannot wait for the morning" });
    else {
      const why =
        offered === undefined
          ? "not at the computer"
          : offered.isShown
            ? "shown at the computer, but not seen there"
            : "the computer did not show it";
      ready.push({ alert, why });
    }
  }

  ready.sort((left, right) => left.alert.at.localeCompare(right.alert.at));
  const isFromNight = ({ alert }: (typeof ready)[number]) =>
    quiet !== null &&
    !isNight &&
    now - quiet.endsAt < MORNING &&
    now >= quiet.endsAt &&
    Date.parse(alert.at) < quiet.endsAt;
  /** When a chat's news may come, if others just made a sound. */
  const burstEnds = ({ threadId, urgency }: PushAlert) =>
    Math.max(
      0,
      ...input.out.flatMap(({ group, loudAt, isStuck }) =>
        // A question does not wait because of a result.
        group === threadId || loudAt === 0 || (urgency !== "news" && !isStuck)
          ? []
          : [loudAt + (group === SUMMARY ? SUMMARY_BURST : BURST)],
      ),
    );
  const inBurst = "right after others, and comes together with them";
  const due = ready.filter(({ alert }) => {
    const until = burstEnds(alert);
    if (until > now) hold.push({ alert, why: inBurst, until });
    return until <= now;
  });
  const recent = input.out.filter(({ loudAt }) => now - loudAt < BURST_LASTS);
  const isPile =
    due.length > 0 &&
    (recent.some(({ group }) => group === SUMMARY) ||
      new Set([...recent.map(({ group }) => group), ...due.map(({ alert }) => alert.threadId)])
        .size >= PILE ||
      (due.length > 1 && due.some(isFromNight)));
  const loudAt = new Map(input.out.map((alert) => [alert.group, alert]));
  let unanswered = input.sounds.filter((at) => at > Math.max(lastActive, input.startedAt)).length;
  let lastSound = Math.max(0, ...input.sounds);
  const add = (alert: PushAlert, group: string, isLoud: boolean, why: string) => {
    tell.push({ alert, group, isLoud, why });
    if (!isLoud) return;
    if (!tell.some((one) => one !== tell.at(-1) && one.group === group && one.isLoud)) {
      unanswered += 1;
    }
    lastSound = now;
  };
  if (isPile) {
    const last = Math.max(loudAt.get(SUMMARY)?.loudAt ?? 0, lastSound);
    for (const { alert, why } of due) {
      const isLoud = alert.urgency !== "news" || now - last >= NEWS_APART;
      add(alert, SUMMARY, isLoud, `${why}, with others that piled up`);
    }
    const merge = recent.flatMap(({ group }) => (group === SUMMARY ? [] : [group]));
    return { offer, tell, drop, hold, merge };
  }
  for (const { alert, why } of due) {
    const isStuck = alert.urgency !== "news";
    if (tell.some(({ group, isLoud }) => isLoud && group !== alert.threadId)) {
      hold.push({ alert, why: inBurst, until: now + BURST });
      continue;
    }
    const known = loudAt.get(alert.threadId);
    const before = tell.find(({ group, isLoud }) => group === alert.threadId && isLoud);
    if (!isStuck && known === undefined && before === undefined && unanswered >= MAX_UNANSWERED) {
      add(alert, SUMMARY, false, `${why}, and ${unanswered} alerts are unanswered`);
      continue;
    }
    const last = before === undefined ? (known?.loudAt ?? 0) : now;
    const isLoud = isStuck
      ? now - last >= STUCK_AGAIN || (before === undefined && known?.isStuck === false)
      : now - last >= NEWS_AGAIN && now - lastSound >= NEWS_APART && unanswered < MAX_UNANSWERED;
    const quietly = last > 0 ? "added to the alert of its chat" : "silent so soon after another";
    add(alert, alert.threadId, isLoud, isLoud ? why : `${why}, ${quietly}`);
  }
  return { offer, tell, drop, hold, merge: [] };
}

const list = (words: ReadonlyArray<string>) => {
  const [last, ...rest] = words.toReversed();
  return rest.length === 0 ? (last ?? "") : `${rest.toReversed().join(", ")} and ${last}`;
};

export interface AlertText {
  readonly title: string;
  readonly body?: string;
}

const NEED_WORDS = {
  reply: "Needs your reply",
  approve: "Needs your approval",
  sign_in: "Needs you to sign in",
  act: "Something for you to do",
} as const satisfies Record<NotificationNeed, string>;
const CARD_WORDS: ReadonlySet<string> = new Set(Object.values(CARD_TITLES));

/** What sets it apart from news, unless its title is already nothing but that. */
const needWords = ({ needs, title }: PushAlert) =>
  needs === undefined || CARD_WORDS.has(title) ? "" : NEED_WORDS[needs];

const URGENCY = { now: 0, blocking: 1, news: 2 };
/** The first of them is the one an alert about one chat names, opens and takes a reply to. */
export const mostUrgentFirst = <Alert extends Pick<PushAlert, "urgency" | "at">>(
  alerts: ReadonlyArray<Alert>,
): ReadonlyArray<Alert> =>
  alerts.toSorted(
    (left, right) =>
      URGENCY[left.urgency] - URGENCY[right.urgency] || right.at.localeCompare(left.at),
  );

/** What an alert says. `place` is where each is from, as far as that may be said. */
export function alertText(
  alerts: ReadonlyArray<PushAlert & { readonly place?: string | undefined }>,
  group: string,
): AlertText {
  const [first, ...rest] = mostUrgentFirst(alerts);
  if (first === undefined) return { title: "" };
  if (rest.length === 0 || group !== SUMMARY) {
    const body = [
      needWords(first),
      first.place,
      // Its words are from before, and would look as if it had come again by mistake.
      first.isBack === true ? "Back from snooze" : "",
      rest.length === 0 ? "" : `${rest.length} more`,
    ]
      .filter(Boolean)
      .join(" · ");
    return { title: first.title, ...(body === "" ? {} : { body }) };
  }
  const count = (urgency: PushAlert["urgency"]) =>
    alerts.filter((alert) => alert.urgency === urgency).length;
  const [problems, stuck, news] = [count("now"), count("blocking"), count("news")];
  const tasks = alerts.filter(
    ({ urgency, needs }) => urgency === "blocking" && (needs === "act" || needs === "sign_in"),
  ).length;
  const questions = stuck - tasks;
  const title = list([
    ...(problems === 0 ? [] : [problems === 1 ? "1 problem" : `${problems} problems`]),
    ...(questions === 0 ? [] : [questions === 1 ? "1 question" : `${questions} questions`]),
    ...(tasks === 0 ? [] : [tasks === 1 ? "1 thing to do" : `${tasks} things to do`]),
    ...(news === 0 ? [] : [news === 1 ? "1 result" : `${news} results`]),
  ]);
  const places = [...new Set(alerts.flatMap(({ place }) => (place ? [place] : [])))];
  const shown = places.length > 4 ? [...places.slice(0, 3), `${places.length - 3} more`] : places;
  return { title: `${title} for you`, ...(shown.length === 0 ? {} : { body: list(shown) }) };
}
