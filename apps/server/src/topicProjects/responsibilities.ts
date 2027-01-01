// oxlint-disable effecttsgo/node-builtin-import -- message refs are computed in synchronous helpers
import * as NodeCrypto from "node:crypto";
import { type MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isClosedResponsibility,
  NEEDED_USER,
  Responsibility,
  type ResponsibilityEvent,
  type ResponsibilityHandler,
  type ResponsibilityKind,
  type ResponsibilityMessage,
  type ResponsibilityOverview,
  type ResponsibilitySource,
  type ResponsibilityStatus,
  type ResponsibilityUserChange,
} from "@t3tools/contracts/responsibility";
import { plainMarkdown, sharedWords, wordsOf } from "@t3tools/shared/messageSubject";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const MAX_HISTORY = 100;
const MAX_SOURCE_CHARS = 4_000;
const MAX_UNTOLD = 50;
const AUTO_TITLE_CHARS = 80;
const EXCERPT_CHARS = 300;

/** Which messages of the project's main chat are still to be accounted for. */
const Chat = Schema.Struct({
  threadId: ThreadId,
  /** Every message before this one is accounted for, or is from before tracking began. */
  since: Schema.String,
  /** Ids of accounted messages from `since` on. */
  accounted: Schema.Array(Schema.String),
  /** Messages the captain was reminded of once, and after which turn. */
  nudged: Schema.Array(Schema.Struct({ messageId: Schema.String, runId: Schema.String })),
});

export const ResponsibilityState = Schema.Struct({
  version: Schema.Literal(1),
  nextId: Schema.Int,
  entries: Schema.Array(Responsibility),
  chat: Schema.optionalKey(Chat),
  /** What the user changed by hand, until the captain has heard. */
  untold: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
  /** Entries the captain changed since it last told the user something, by id. */
  discussed: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Entries from before T3 Code kept `message` have been given one where the chat has it. */
  messagesFilled: Schema.optionalKey(Schema.Boolean),
  /** Entries that led to a message about something else have been put right. */
  messagesChecked: Schema.optionalKey(Schema.Boolean),
  /** Stalls the captain was told of (`StaleEntry.key`), for as long as they last. */
  staleTold: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Entries whose words the captain was shown before it closes them, with how many there were. */
  closing: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Entries that waited for the user while lists still said so, until the captain has heard. */
  cleared: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        question: Schema.optionalKey(Schema.String),
        isResolved: Schema.optionalKey(Schema.Literal(true)),
      }),
    ),
  ),
});
export type ResponsibilityState = typeof ResponsibilityState.Type;

export const NO_RESPONSIBILITIES: ResponsibilityState = {
  version: 1,
  nextId: 1,
  entries: [],
  untold: [],
};

const textOf = (value: unknown) => (typeof value === "string" ? value : undefined);

/**
 * What a list says of its entries that wait for the user, from back when one could. Those are under
 * way now, and their captain has yet to hear.
 */
export function waitsIn(list: unknown): NonNullable<ResponsibilityState["cleared"]> {
  if (!Predicate.isObject(list)) return [];
  const { entries } = list as Readonly<Record<string, unknown>>;
  return (Array.isArray(entries) ? entries : []).flatMap((entry: unknown) => {
    if (!Predicate.isObject(entry)) return [];
    const { id, status, message, asks, settledAt } = entry as Readonly<Record<string, unknown>>;
    if (typeof id !== "string" || status !== NEEDED_USER) return [];
    const question =
      (Predicate.isObject(message)
        ? textOf((message as Readonly<Record<string, unknown>>).question)
        : undefined) ?? textOf(asks);
    return [
      {
        id,
        ...(question === undefined ? {} : { question }),
        ...(typeof settledAt === "string" ? { isResolved: true as const } : {}),
      },
    ];
  });
}

/** A user message by a name short enough for an agent to repeat. */
export const messageRef = (messageId: string) =>
  `m${NodeCrypto.createHash("sha256").update(messageId, "utf8").digest("hex").slice(0, 8)}`;

export const excerpt = (text: string, limit = EXCERPT_CHARS) =>
  text.length <= limit ? text : `${text.slice(0, limit).toWellFormed()}…`;

export const toSource = (
  message: Pick<ResponsibilitySource, "messageId" | "threadId" | "text" | "sentAt">,
): ResponsibilitySource => ({ ...message, text: excerpt(message.text, MAX_SOURCE_CHARS) });

const titleFrom = (text: string) => {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find(Boolean);
  return line === undefined ? "Message with only attachments" : excerpt(line, AUTO_TITLE_CHARS);
};

const sameHandler = (left: ResponsibilityHandler, right: ResponsibilityHandler) =>
  left.type === "thread"
    ? right.type === "thread" && left.threadId === right.threadId
    : left.type === "schedule"
      ? right.type === "schedule" && left.scheduledTaskId === right.scheduledTaskId
      : left.type === right.type;

const withEvents = (
  entry: Responsibility,
  events: ReadonlyArray<ResponsibilityEvent>,
): Responsibility => ({
  ...entry,
  history: [...entry.history, ...events].slice(-MAX_HISTORY),
  updatedAt: events.at(-1)?.at ?? entry.updatedAt,
});

const setStatus = (
  entry: Responsibility,
  status: ResponsibilityStatus,
  by: ResponsibilityEvent["by"],
  at: string,
): Responsibility => {
  if (entry.status === status) return entry;
  // It moved on, so there is nothing to come back to.
  const { closedAt: _, snoozed: __, ...open } = entry;
  const next: Responsibility = { ...open, status };
  return withEvents(isClosedResponsibility(next) ? { ...next, closedAt: at } : next, [
    { at, by, type: "status", status },
  ]);
};

export interface CaptainSnooze {
  /** When the user wants to hear of it again, in UTC. Null brings it back now. */
  readonly snoozeUntil?: string | null | undefined;
}

const snooze = (
  entry: Responsibility,
  { snoozeUntil: until }: CaptainSnooze,
  at: string,
): Responsibility => {
  if (until === undefined) return entry;
  const { snoozed, ...rest } = entry;
  if (until === null) return rest;
  return { ...rest, snoozed: snoozed?.until === until ? snoozed : { until, at } };
};

const newEntry = (
  state: ResponsibilityState,
  fields: Pick<Responsibility, "title" | "kind" | "status" | "handlers" | "sources"> & {
    readonly note?: string | undefined;
    readonly alsoIn?: ReadonlyArray<string> | undefined;
  },
  by: ResponsibilityEvent["by"],
  at: string,
): readonly [ResponsibilityState, Responsibility] => {
  const { note, alsoIn = [], ...rest } = fields;
  const entry: Responsibility = {
    id: `r${state.nextId}`,
    ...rest,
    ...(note === undefined || note === "" ? {} : { note }),
    ...(alsoIn.length === 0 ? {} : { alsoIn }),
    history: [{ at, by, type: "added", status: fields.status }],
    createdAt: at,
    updatedAt: at,
    ...(isClosedResponsibility(fields) ? { closedAt: at } : {}),
  };
  return [{ ...state, nextId: state.nextId + 1, entries: [...state.entries, entry] }, entry];
};

const replaceEntry = (state: ResponsibilityState, entry: Responsibility): ResponsibilityState => ({
  ...state,
  entries: state.entries.map((existing) => (existing.id === entry.id ? entry : existing)),
});

/** Marks messages as dealt with. T3 Code's own placeholder for one goes, unless it is in `keep`. */
const account = (
  state: ResponsibilityState,
  messageIds: ReadonlyArray<string>,
  keep: ReadonlySet<string> = new Set(),
): ResponsibilityState => {
  if (messageIds.length === 0) return state;
  const ids = new Set(messageIds);
  const { chat } = state;
  return {
    ...state,
    entries: state.entries.filter(
      (entry) =>
        entry.status !== "not_picked_up" ||
        keep.has(entry.id) ||
        !entry.sources.some(({ messageId }) => ids.has(messageId)),
    ),
    ...(chat === undefined
      ? {}
      : {
          chat: {
            ...chat,
            accounted: [...new Set([...chat.accounted, ...messageIds])],
            nudged: chat.nudged.filter(({ messageId }) => !ids.has(messageId)),
          },
        }),
  };
};

export interface CaptainAddition extends CaptainSnooze {
  readonly title: string;
  readonly kind?: ResponsibilityKind | undefined;
  readonly status?: ResponsibilityStatus | undefined;
  readonly note?: string | undefined;
  /** Other projects it shows in, by slug. */
  readonly alsoIn?: ReadonlyArray<string> | undefined;
  readonly sources: ReadonlyArray<ResponsibilitySource>;
  readonly handlers: ReadonlyArray<ResponsibilityHandler>;
}
export interface CaptainEdit extends CaptainSnooze {
  readonly id: string;
  readonly title?: string | undefined;
  readonly kind?: ResponsibilityKind | undefined;
  readonly status?: ResponsibilityStatus | undefined;
  readonly note?: string | undefined;
  /** Replaces the earlier ones. */
  readonly alsoIn?: ReadonlyArray<string> | undefined;
  readonly sources: ReadonlyArray<ResponsibilitySource>;
  readonly handlers: ReadonlyArray<ResponsibilityHandler>;
  readonly removeHandlers?: ReadonlyArray<ResponsibilityHandler> | undefined;
}
export interface CaptainChange {
  readonly add?: ReadonlyArray<CaptainAddition> | undefined;
  readonly update?: ReadonlyArray<CaptainEdit> | undefined;
  /** Messages that need no entry: answered on the spot, or not a request. */
  readonly noAction?: ReadonlyArray<MessageId> | undefined;
}

const applyEdit = (entry: Responsibility, edit: CaptainEdit, at: string): Responsibility => {
  const events: ResponsibilityEvent[] = [];
  let next = entry;
  const { title, kind, note } = edit;
  if (title !== undefined && title !== entry.title) {
    next = { ...next, title };
    events.push({ at, by: "captain", type: "renamed", text: title });
  }
  if (kind !== undefined) next = { ...next, kind };
  if (edit.alsoIn !== undefined) {
    const { alsoIn: _, ...rest } = next;
    next = edit.alsoIn.length === 0 ? rest : { ...rest, alsoIn: edit.alsoIn };
  }
  if (note !== undefined && note !== (entry.note ?? "")) {
    const { note: _, ...rest } = next;
    next = note === "" ? rest : { ...rest, note };
    if (note !== "") events.push({ at, by: "captain", type: "note", text: note });
  }
  const removed = edit.removeHandlers ?? [];
  const kept = next.handlers.filter((held) => !removed.some((gone) => sameHandler(held, gone)));
  const linked = edit.handlers.filter((added) => !kept.some((held) => sameHandler(held, added)));
  // One linked before its machine was known leads nowhere until it names it.
  const placed = kept.map((held) =>
    (held.type === "thread" || held.type === "schedule") && held.environmentId === undefined
      ? (edit.handlers.find(
          (added) =>
            sameHandler(held, added) &&
            "environmentId" in added &&
            added.environmentId !== undefined,
        ) ?? held)
      : held,
  );
  next = { ...next, handlers: [...placed, ...linked] };
  for (const handler of linked) {
    if (handler.type === "thread" || handler.type === "schedule") {
      events.push({ at, by: "captain", type: "linked", text: handler.title });
    }
  }
  const known = new Set(next.sources.map(({ messageId }) => messageId));
  const written = edit.sources.filter(({ messageId }) => !known.has(messageId));
  next = { ...next, sources: [...next.sources, ...written] };
  next = withEvents(next, events);
  // Touching a placeholder picks it up, and work that got a thread has started.
  const status =
    edit.status ??
    (linked.some(({ type }) => type === "thread") &&
    (next.status === "not_picked_up" || next.status === "not_started")
      ? "in_progress"
      : next.status === "not_picked_up"
        ? "not_started"
        : next.status);
  return snooze(setStatus(next, status, "captain", at), edit, at);
};

interface HeldClosing {
  readonly id: string;
  /** Names the entry with the words it has now, so that later ones are looked at again. */
  readonly key: string;
  readonly sources: ReadonlyArray<ResponsibilitySource>;
}

/**
 * Holds back the entries a captain closes as done, once, so that it reads the user's own words for
 * them first: its title and note can have drifted from what they asked for. The rest of the change
 * goes ahead, and closing one again closes it. New words since then are shown again. Those in `met`,
 * by `key`, were compared with the user's words already.
 */
export function holdClosing(
  state: ResponsibilityState,
  change: CaptainChange,
  met: ReadonlySet<string> = new Set(),
): {
  readonly state: ResponsibilityState;
  readonly change: CaptainChange;
  readonly held: ReadonlyArray<HeldClosing>;
} {
  const shown = new Set(state.closing);
  const held: HeldClosing[] = [];
  const keyOf = (id: string, count: number) => `${id}:${count}`;
  const update = change.update?.map((edit) => {
    const entry = state.entries.find(({ id }) => id === edit.id);
    if (edit.status !== "done" || entry === undefined || isClosedResponsibility(entry)) return edit;
    const known = new Set(entry.sources.map(({ messageId }) => messageId));
    const sources = [
      ...entry.sources,
      ...edit.sources.filter(({ messageId }) => !known.has(messageId)),
    ];
    const key = keyOf(entry.id, sources.length);
    if (sources.length === 0 || shown.has(key) || met.has(key)) return edit;
    held.push({ id: entry.id, key, sources });
    const { status: _, ...rest } = edit;
    return rest;
  });
  if (update === undefined) return { state, change, held };
  // One that is touched without being closed is under way again.
  const touched = new Set(update.map(({ id }) => id));
  const closing = [
    ...[...shown].filter((key) => !touched.has(key.slice(0, key.lastIndexOf(":")))),
    ...held.map(({ key }) => key),
  ];
  const { closing: _, ...rest } = state;
  return {
    state: closing.length === 0 ? rest : { ...rest, closing },
    change: { ...change, update },
    held,
  };
}

const WORDS_SHOWN = 5;
const WORDS_LENGTH = 700;

export const wordsFrom = ({ text }: Pick<ResponsibilitySource, "text">) =>
  plainMarkdown(text).trim() || "(attachments only)";

export const closingNote = ({ id, sources }: HeldClosing) => {
  const left = sources.length - WORDS_SHOWN;
  return `${id} is still open. First check it against the user's own words${left > 0 ? `, the last ${WORDS_SHOWN} of ${sources.length} messages` : ""}: ${sources
    .slice(-WORDS_SHOWN)
    .map((source) => JSON.stringify(excerpt(wordsFrom(source), WORDS_LENGTH)))
    .join(
      ", ",
    )}. Can they use every part of that now, the way they asked for it? If so, set \`done\` again. If a part is missing, not live yet, or only works under a condition they did not accept, keep it open, or give that part its own entry first.`;
};

/** What the captain said happened. All of it applies, or none and the reason comes back. */
export function applyCaptainChange(
  initial: ResponsibilityState,
  change: CaptainChange,
  at: string,
): Result.Result<
  { readonly state: ResponsibilityState; readonly touched: ReadonlyArray<string> },
  string
> {
  let state = initial;
  const touched: string[] = [];
  const accounted: string[] = [];
  for (const edit of change.update ?? []) {
    const entry = state.entries.find(({ id }) => id === edit.id);
    if (entry === undefined) {
      return Result.fail(
        `There is no responsibility ${edit.id}. \`t3_responsibilities_list\` has every id.`,
      );
    }
    state = replaceEntry(state, applyEdit(entry, edit, at));
    touched.push(entry.id);
    accounted.push(
      ...edit.sources.map(({ messageId }) => messageId),
      ...entry.sources.map(({ messageId }) => messageId),
    );
  }
  for (const { sources, handlers, ...fields } of change.add ?? []) {
    // A repeated call, or a second look at the same message, must not list an ask twice. Asking for
    // the same thing again in another message is a new ask.
    const same = state.entries.find(
      (entry) =>
        entry.status !== "not_picked_up" &&
        !isClosedResponsibility(entry) &&
        fold(entry.title) === fold(fields.title) &&
        (sources.length === 0 ||
          entry.sources.length === 0 ||
          sources.some(({ messageId }) =>
            entry.sources.some((source) => source.messageId === messageId),
          )),
    );
    if (same !== undefined) {
      const { title: _, ...rest } = fields;
      state = replaceEntry(state, applyEdit(same, { id: same.id, ...rest, sources, handlers }, at));
      touched.push(same.id);
    } else {
      const [next, entry] = newEntry(
        state,
        {
          title: fields.title,
          kind: fields.kind ?? "task",
          status:
            fields.status ??
            (handlers.some(({ type }) => type === "thread") ? "in_progress" : "not_started"),
          note: fields.note,
          alsoIn: fields.alsoIn,
          handlers,
          sources,
        },
        "captain",
        at,
      );
      state = replaceEntry(next, snooze(entry, fields, at));
      touched.push(entry.id);
    }
    accounted.push(...sources.map(({ messageId }) => messageId));
  }
  return Result.succeed({
    state: account(
      touched.length === 0
        ? state
        : { ...state, discussed: [...new Set([...(state.discussed ?? []), ...touched])] },
      [...accounted, ...(change.noAction ?? [])],
      new Set(touched),
    ),
    touched,
  });
}

/** Something the captain told the user. */
export type CaptainMessage = Pick<
  ResponsibilityMessage,
  "messageId" | "threadId" | "text" | "sentAt"
> & {
  /** The entries the captain sent it for, by id, where it said so. */
  readonly names?: ReadonlyArray<string> | undefined;
};

const fold = (text: string) => text.trim().replace(/\s+/gu, " ").toLowerCase();
/** A word without its ending, so that "clean-ups" and "cleaned" say the same as "clean". */
const stemOf = (word: string) =>
  word.length <= 4
    ? word.replace(/s$/u, "")
    : word
        .replace(/ies$/u, "y")
        .replace(/(?:ing|ed|es|s)$/u, "")
        .replace(/(.)\1$/u, "$1")
        .replace(/e$/u, "");
const stemsOf = (text: string): ReadonlySet<string> =>
  new Set([...wordsOf(plainMarkdown(text))].map(stemOf));

interface SubjectMatch {
  /** The captain sent the message for this entry. */
  readonly isNamed: boolean;
  /** How much of what sets the entry apart the message has, from 0 to 1: its title and note. */
  readonly all: number;
  /** The same for the title, for title and note, and for both in one passage of it: from 0 to 4. */
  readonly score: number;
}

type SubjectMatcher = (entry: Responsibility, message: CaptainMessage) => SubjectMatch;

/**
 * Compares messages with the entries of a list. A word that is all over the list, such as the name
 * of the project, says little about which entry a message is about.
 */
function subjectMatcher(entries: ReadonlyArray<Responsibility>): SubjectMatcher {
  const stems = new Map<string, ReadonlySet<string>>();
  const read = (text: string) => {
    const known = stems.get(text) ?? stemsOf(text);
    stems.set(text, known);
    return known;
  };
  const subject = ({ title, note = "" }: Responsibility) => read(`${title}\n${note}`);
  const texts = entries.flatMap((entry) => [
    subject(entry),
    ...entry.sources.map(({ text }) => read(text)),
    ...entry.history.flatMap(({ text }) => (text === undefined ? [] : [read(text)])),
    ...(entry.message === undefined ? [] : [read(entry.message.text)]),
  ]);
  const counts = new Map<string, number>();
  for (const words of texts) {
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const weigh = (words: Iterable<string>) => {
    let weight = 0;
    for (const word of words) {
      weight += Math.log((texts.length + 4) / ((counts.get(word) ?? 0) + 1));
    }
    return weight;
  };
  const share = (words: ReadonlySet<string>, said: ReadonlySet<string>) =>
    words.size === 0 ? 0 : weigh([...words].filter((word) => said.has(word))) / weigh(words);
  const passages = new Map<string, ReadonlyArray<ReadonlySet<string>>>();
  const passagesOf = (text: string) => {
    const paragraphs = text.split(/\n{2,}/u).map(stemsOf);
    const known =
      passages.get(text) ??
      paragraphs.map((words, index) => new Set([...words, ...(paragraphs[index + 1] ?? [])]));
    passages.set(text, known);
    return known;
  };
  return (entry, message) => {
    const both = (said: ReadonlySet<string>) =>
      share(read(entry.title), said) + share(subject(entry), said);
    const said = read(message.text);
    return {
      isNamed: message.names?.includes(entry.id) === true,
      all: share(subject(entry), said),
      score: both(said) + Math.max(0, ...passagesOf(message.text).map(both)),
    };
  };
}

/**
 * Links that led to other work stayed under both limits. Rather no link than a wrong one: a click
 * then opens what the user asked for.
 */
const isAbout = ({ isNamed, all, score }: SubjectMatch) => isNamed || score >= 1.5 || all >= 0.6;

/** Whether words are enough without the turn, among everything the captain ever said. */
const isClearlyAbout = ({ isNamed, score }: SubjectMatch) => isNamed || score >= 2.4;

/** The last message that says about as much on the subject as any other does. One it names wins. */
const closestMessage = (
  entry: Responsibility,
  said: ReadonlyArray<CaptainMessage>,
  match: SubjectMatcher,
) => {
  const scored = said.map((message) => ({ message, ...match(entry, message) }));
  const named = scored.findLast(({ isNamed }) => isNamed);
  if (named !== undefined) return named.message;
  const best = Math.max(0, ...scored.map(({ score }) => score));
  return scored.findLast(({ score }) => score > 0 && score * 1.5 >= best)?.message;
};

/** Names most of what the entry's title does. A note can mention other work in passing. */
const isOnSubject = ({ title }: Responsibility, { text }: CaptainMessage) => {
  const words = wordsOf(title);
  const matches = sharedWords(words, wordsOf(text));
  return matches >= Math.min(2, words.size) && matches * 2 >= words.size;
};

const withMessage = (entry: Responsibility, message: CaptainMessage): Responsibility => ({
  ...entry,
  message: {
    messageId: message.messageId,
    threadId: message.threadId,
    text: excerpt(plainMarkdown(message.text).replace(/\s+/gu, " ").trim()),
    sentAt: message.sentAt,
    status: entry.status,
  },
});

const isScheduledBy = (entry: Responsibility, scheduledTaskId: string | undefined) =>
  scheduledTaskId !== undefined &&
  entry.handlers.some(
    (handler) => handler.type === "schedule" && handler.scheduledTaskId === scheduledTaskId,
  );

/**
 * Gives the entries a turn changed the message that turn told the user about them, so that a click
 * on an entry can lead there: one it sent for the entry, or else one that is about the same. A
 * turn that says nothing about an entry leaves it as it is. A click on it then leads to what the
 * user asked for, and never to a message about other work.
 */
export function linkMessages(
  state: ResponsibilityState,
  turn: {
    /** What the captain told the user in the turn, oldest first. */
    readonly said: ReadonlyArray<CaptainMessage>;
    readonly startedAt: string;
    /** The scheduled task the turn ran for. */
    readonly scheduledTaskId?: string | undefined;
    readonly ended: boolean;
  },
): ResponsibilityState {
  const { said } = turn;
  // After a silent turn, the reminder's answer or the next one may still say something about them.
  if (said.length === 0) return state;
  const discussed = new Set(state.discussed);
  const match = subjectMatcher(state.entries);
  const entries = state.entries.map((entry) => {
    const isRun = isScheduledBy(entry, turn.scheduledTaskId);
    const isNamed = said.some(({ names }) => names?.includes(entry.id) === true);
    if (!isRun && !isNamed && !discussed.has(entry.id)) return entry;
    const changes = entry.history.filter(({ at, by }) => by === "captain" && at >= turn.startedAt);
    const moved = changes.some(({ type }) => type === "status" || type === "added");
    const isNews = isRun || moved || (changes.length > 0 && entry.message === undefined);
    // The captain may have tidied the list while it talked about something else.
    const candidates = said.filter((message) =>
      isNews
        ? isAbout(match(entry, message))
        : isOnSubject(entry, message) || match(entry, message).isNamed,
    );
    // What a schedule's run found can use none of the words, but then it is not about other work.
    const found = () =>
      said.findLast(
        (message) =>
          !state.entries.some((other) => other.id !== entry.id && isAbout(match(other, message))),
      );
    const message = closestMessage(entry, candidates, match) ?? (isRun ? found() : undefined);
    return message === undefined || message.messageId === entry.message?.messageId
      ? entry
      : withMessage(entry, message);
  });
  if (turn.ended && state.discussed !== undefined) {
    const { discussed: _, ...rest } = state;
    return { ...rest, entries };
  }
  return entries.some((entry, index) => entry !== state.entries[index])
    ? { ...state, entries }
    : state;
}

export interface CaptainTurn {
  readonly startedAt: string;
  /** Null while it runs. */
  readonly endedAt: string | null;
  readonly scheduledTaskId?: string | undefined;
  readonly said: ReadonlyArray<CaptainMessage>;
}

/** The turn an entry last changed in, or its schedule last ran in. */
const turnOf = (entry: Responsibility, turns: ReadonlyArray<CaptainTurn>, changedAt: string) =>
  turns.findLast(
    ({ said, scheduledTaskId }) => said.length > 0 && isScheduledBy(entry, scheduledTaskId),
  ) ??
  turns.findLast(
    ({ startedAt, endedAt }) =>
      startedAt <= changedAt && (endedAt === null || endedAt >= changedAt),
  );

/** What the chat has about an entry whose link is missing or wrong. */
function findMessage(
  entry: Responsibility,
  turns: ReadonlyArray<CaptainTurn>,
  match: SubjectMatcher,
): CaptainMessage | undefined {
  const pick = (said: ReadonlyArray<CaptainMessage>) => closestMessage(entry, said, match);
  const changes = entry.history.filter(({ by }) => by === "captain");
  const changedAt = changes.at(-1)?.at;
  if (changedAt === undefined) return undefined;
  const inTurn = turnOf(entry, turns, changedAt)?.said ?? [];
  return (
    pick(inTurn.filter((message) => isAbout(match(entry, message)))) ??
    // A list can be filled or tidied in silence, so only the subject can tell.
    pick(
      turns.flatMap(({ said }) => said).filter((message) => isClearlyAbout(match(entry, message))),
    )
  );
}

/**
 * Goes through the messages the entries lead to, once. Those from before `message` existed get one
 * where the chat has it. One that leads to a message about something else, as they could when a turn
 * told the user about other work, leads to the right one, or to none.
 */
export function fillMessages(
  state: ResponsibilityState,
  /** Of the project's main chat, oldest first. */
  turns: ReadonlyArray<CaptainTurn>,
): ResponsibilityState {
  const match = subjectMatcher(state.entries);
  const everything = new Map(
    turns.flatMap(({ said }) => said.map((message) => [message.messageId, message] as const)),
  );
  return {
    ...state,
    messagesFilled: true,
    messagesChecked: true,
    entries: state.entries.map((entry) => {
      if (entry.status === "not_picked_up") return entry;
      const { message: led, ...rest } = entry;
      const current = led === undefined ? undefined : everything.get(led.messageId);
      // Of another chat, so there is nothing to compare it with.
      if (led !== undefined && current === undefined) return entry;
      if (current !== undefined && isAbout(match(entry, current))) return entry;
      const right = findMessage(entry, turns, match);
      return right === undefined ? rest : withMessage(entry, right);
    }),
  };
}

export interface UserChangeOutcome {
  readonly state: ResponsibilityState;
  /** True when the captain should act now instead of hearing about it with its next message. */
  readonly wakes: boolean;
}

/** What the user did by hand. Undefined when the entry it names is gone. */
export function applyUserChange(
  initial: ResponsibilityState,
  change: ResponsibilityUserChange,
  at: string,
): UserChangeOutcome | undefined {
  const tell = (state: ResponsibilityState, text: string): ResponsibilityState => ({
    ...state,
    untold: [...state.untold, { id: `${at}:${state.untold.length}`, text }].slice(-MAX_UNTOLD),
  });
  if (change.type === "add") {
    const [state, entry] = newEntry(
      initial,
      { title: change.title, kind: "task", status: "not_started", handlers: [], sources: [] },
      "user",
      at,
    );
    return { state: tell(state, `added ${entry.id} ${JSON.stringify(entry.title)}`), wakes: true };
  }
  const entry = initial.entries.find(({ id }) => id === change.id);
  if (entry === undefined) return undefined;
  const label = `${entry.id} ${JSON.stringify(entry.title)}`;
  switch (change.type) {
    case "rename": {
      if (entry.title === change.title) return { state: initial, wakes: false };
      const renamed = withEvents({ ...entry, title: change.title }, [
        { at, by: "user", type: "renamed", text: change.title },
      ]);
      return {
        state: tell(
          replaceEntry(initial, renamed),
          `renamed ${label} to ${JSON.stringify(change.title)}`,
        ),
        wakes: false,
      };
    }
    case "move": {
      const rest = initial.entries.filter(({ id }) => id !== entry.id);
      const target = rest.findIndex(({ id }) => id === change.targetId);
      if (target < 0)
        return change.targetId === entry.id ? { state: initial, wakes: false } : undefined;
      const entries = rest.toSpliced(target + (change.placement === "after" ? 1 : 0), 0, entry);
      return {
        state: tell(
          { ...initial, entries },
          `moved ${label} ${change.placement} ${change.targetId}; the list is in their order of priority`,
        ),
        wakes: false,
      };
    }
    case "close": {
      if (entry.status === change.status) return { state: initial, wakes: false };
      const working =
        !isClosedResponsibility(entry) &&
        entry.handlers.some(({ type }) => type === "thread" || type === "schedule");
      const dropped = change.status === "dropped";
      return {
        state: tell(
          replaceEntry(initial, setStatus(entry, change.status, "user", at)),
          dropped
            ? `dropped ${label}; stop any work that is only for it`
            : `marked ${label} as done`,
        ),
        wakes: dropped && working,
      };
    }
    case "reopen": {
      if (!isClosedResponsibility(entry)) return { state: initial, wakes: false };
      return {
        state: tell(
          replaceEntry(initial, setStatus(entry, "not_started", "user", at)),
          `reopened ${label}; it still needs work`,
        ),
        wakes: true,
      };
    }
  }
}

export interface ChatMessage {
  readonly messageId: MessageId;
  readonly text: string;
  readonly sentAt: string;
  /** Still waiting for its turn, or in one that has not ended. */
  readonly pending: boolean;
}

const isSettled = (state: ResponsibilityState) => {
  const settled = new Set<string>(state.chat?.accounted);
  for (const { sources } of state.entries)
    for (const { messageId } of sources) settled.add(messageId);
  return ({ messageId }: Pick<ChatMessage, "messageId">) => settled.has(messageId);
};

/** The messages the captain has yet to account for, oldest first. */
export const unaccountedMessages = <Message extends Pick<ChatMessage, "messageId" | "sentAt">>(
  state: ResponsibilityState,
  threadId: ThreadId,
  messages: ReadonlyArray<Message>,
): ReadonlyArray<Message> => {
  const { chat } = state;
  if (chat === undefined || chat.threadId !== threadId) return [];
  const settled = isSettled(state);
  return messages.filter((message) => message.sentAt >= chat.since && !settled(message));
};

/** Begins with `since`, so a chat from before tracking keeps its history out of the list. */
export const trackChat = (
  state: ResponsibilityState,
  threadId: ThreadId,
  since: string,
): ResponsibilityState =>
  state.chat?.threadId === threadId
    ? state
    : { ...state, chat: { threadId, since, accounted: [], nudged: [] } };

/** Forgets the ids of accounted messages that `since` can speak for instead. */
const compactChat = (
  state: ResponsibilityState,
  messages: ReadonlyArray<ChatMessage>,
): ResponsibilityState => {
  const { chat } = state;
  if (chat === undefined) return state;
  const settled = isSettled(state);
  const tracked = messages.filter(({ sentAt }) => sentAt >= chat.since);
  const since =
    tracked.find((message) => message.pending || !settled(message))?.sentAt ??
    tracked.at(-1)?.sentAt ??
    chat.since;
  const recent = new Set<string>(
    tracked.filter(({ sentAt }) => sentAt >= since).map(({ messageId }) => messageId),
  );
  // Most turns change nothing, and an unchanged state is not written.
  if (since === chat.since && chat.accounted.every((id) => recent.has(id))) return state;
  return {
    ...state,
    chat: {
      ...chat,
      since,
      accounted: chat.accounted.filter((id) => recent.has(id)),
      nudged: chat.nudged.filter(({ messageId }) => recent.has(messageId)),
    },
  };
};

/**
 * Checks the chat once a turn is over. A message the captain neither tracked nor answered comes
 * back in `nudge` once. After that, or when the captain cannot be reminded, it joins the list as
 * not picked up. `messages` are the chat's user messages, oldest first.
 */
export function settleChat(
  initial: ResponsibilityState,
  input: {
    readonly threadId: ThreadId;
    readonly messages: ReadonlyArray<ChatMessage>;
    /** The turn that ended. Its end can be reported more than once. */
    readonly runId: string;
    /** Something is about to start the captain's next turn, such as the reminder itself. */
    readonly continues: boolean;
    /** False once the user stopped the captain: a reminder would start it again. */
    readonly canNudge: boolean;
    readonly now: string;
  },
): { readonly state: ResponsibilityState; readonly nudge: ReadonlyArray<ChatMessage> } {
  const missed = unaccountedMessages(initial, input.threadId, input.messages).filter(
    ({ pending }) => !pending,
  );
  const nudged = new Map(initial.chat?.nudged.map(({ messageId, runId }) => [messageId, runId]));
  // The same turn again gives the same reminder, which is sent once whatever happened in between.
  const nudge = input.canNudge
    ? missed.filter(({ messageId }) => (nudged.get(messageId) ?? input.runId) === input.runId)
    : [];
  const nudging = new Set(nudge);
  // The next turn has what this one missed in front of it, and is checked too.
  if (input.canNudge && input.continues) {
    return { state: compactChat(initial, input.messages), nudge: [] };
  }
  let state = initial;
  for (const message of missed) {
    if (nudging.has(message)) continue;
    [state] = newEntry(
      state,
      {
        title: titleFrom(message.text),
        kind: "task",
        status: "not_picked_up",
        handlers: [],
        sources: [
          toSource({
            messageId: message.messageId,
            threadId: input.threadId,
            text: message.text,
            sentAt: message.sentAt,
          }),
        ],
      },
      "t3",
      input.now,
    );
  }
  const fresh = nudge.filter(({ messageId }) => !nudged.has(messageId));
  if (fresh.length > 0 && state.chat !== undefined) {
    state = {
      ...state,
      chat: {
        ...state.chat,
        nudged: [
          ...state.chat.nudged,
          ...fresh.map(({ messageId }) => ({ messageId, runId: input.runId })),
        ],
      },
    };
  }
  return { state: compactChat(state, input.messages), nudge };
}

export const forgetTold = (
  state: ResponsibilityState,
  told: ReadonlySet<string>,
): ResponsibilityState => ({ ...state, untold: state.untold.filter(({ id }) => !told.has(id)) });

export const overviewOf = ({ entries }: ResponsibilityState): ResponsibilityOverview => {
  const open = entries.filter((entry) => !isClosedResponsibility(entry));
  const linkedTo = [...new Set(entries.flatMap(({ alsoIn = [] }) => alsoIn))];
  return {
    open: open.map(({ id, title, kind, status, handlers, snoozed, alsoIn, updatedAt }) => ({
      id,
      title,
      kind,
      status,
      handlers,
      ...(snoozed === undefined ? {} : { snoozed }),
      ...(alsoIn === undefined ? {} : { alsoIn }),
      updatedAt,
    })),
    closedCount: entries.length - open.length,
    ...(linkedTo.length === 0 ? {} : { linkedTo }),
  };
};
