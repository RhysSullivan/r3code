import type {
  EnvironmentId,
  MessageId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isClosedResponsibility,
  isSnoozedResponsibility,
  type Responsibility,
  type ResponsibilityHandler,
  type ResponsibilityStatus,
  type ResponsibilitySummary,
} from "@t3tools/contracts/responsibility";
import * as Atom from "effect/reactivity/Atom";
import { msg, type M } from "gt-i18n";
import * as DateTime from "effect/DateTime";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { topicProjectGraph, topicProjectsOver } from "@t3tools/shared/topicProjectGraph";

import { scopedThreadKey } from "./environment/scoped.ts";
import { parseThreadKey, threadKey } from "./state/entities.ts";
import {
  type CaptainThreadGroup,
  captainRowThreadKey,
  groupCaptainThreads,
} from "./state/captain.ts";
import { type EnvironmentThreadShell, resolveThreadWorkingStartedAt } from "./state/models.ts";
import { formatSubagentDisplayTitle } from "./state/subagentDisplay.ts";
import { promptTitle } from "./state/subagentRuntime.ts";
import type { ThreadSubagentOverviewRow } from "./state/threadSubagents.ts";
import { resolveThreadListStatus } from "./state/threadStatus.ts";
import type { TopicProject, TopicProjectCopy } from "./topicProjects.ts";
import { type TopicProjectArrangement, topicProjectBranch } from "./topicProjectTree.ts";

/** The live shells of the threads that entries name, by `scopedThreadKey`. */
export function createResponsibilityThreadsAtom(input: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
}) {
  const family = Atom.family((joinedKeys: string) =>
    Atom.make(
      (get): ReadonlyMap<string, EnvironmentThreadShell | null> =>
        new Map(
          (joinedKeys === "" ? [] : joinedKeys.split("\n")).map((key) => {
            const ref = parseThreadKey(key);
            return [scopedThreadKey(ref), get(input.threadShellAtom(ref))];
          }),
        ),
    ).pipe(Atom.withLabel("responsibility-threads")),
  );
  return (entries: ReadonlyArray<Pick<ResponsibilitySummary, "handlers">>, home: EnvironmentId) =>
    family(
      [
        ...new Set(
          entries.flatMap(({ handlers }) =>
            handlers.flatMap((handler) =>
              handler.type === "thread"
                ? [
                    threadKey({
                      environmentId: handler.environmentId ?? home,
                      threadId: handler.threadId,
                    }),
                  ]
                : [],
            ),
          ),
        ),
      ]
        .sort()
        .join("\n"),
    );
}

/** The longest a timer can wait. */
const MAX_TIMER_MS = 2_147_483_647;

/** The time, in UTC. It moves on when the next entry that was put off comes back. */
export const responsibilityClockAtom = (() => {
  const family = Atom.family((joinedTimes: string) =>
    Atom.make((get) => {
      // oxlint-disable-next-line effecttsgo/global-date -- runs outside an Effect, next to the timer it sets
      const now = Date.now();
      const next = joinedTimes
        .split("\n")
        .map((time) => Date.parse(time))
        .filter((time) => time > now)
        .reduce((soonest, time) => Math.min(soonest, time), Number.POSITIVE_INFINITY);
      if (next !== Number.POSITIVE_INFINITY) {
        // oxlint-disable-next-line effecttsgo/global-timers -- an atom has no Effect scope of its own
        const timer = setTimeout(() => get.refreshSelf(), Math.min(next - now + 50, MAX_TIMER_MS));
        get.addFinalizer(() => clearTimeout(timer));
      }
      // oxlint-disable-next-line effecttsgo/global-date -- as above
      return new Date(now).toISOString();
    }).pipe(Atom.withLabel("responsibility-clock")),
  );
  return (entries: ReadonlyArray<Pick<ResponsibilitySummary, "snoozed">>) =>
    family(
      [...new Set(entries.flatMap(({ snoozed }) => (snoozed === undefined ? [] : [snoozed.until])))]
        .sort()
        .join("\n"),
    );
})();

/**
 * The copy whose list counts: the one on the machine of the project's main chat, because that
 * chat's captain keeps it.
 */
export const responsibilityCopy = (
  project: Pick<TopicProject, "copies" | "primary">,
  mainChat: Pick<EnvironmentThreadShell, "environmentId"> | undefined,
): TopicProjectCopy =>
  project.copies.find(({ environmentId }) => environmentId === mainChat?.environmentId) ??
  project.primary;

export type ResponsibilityHandlerState = "asking" | "working" | "failed" | "finished" | "unknown";

export interface ResponsibilityHandlerView {
  readonly key: string;
  readonly type: ResponsibilityHandler["type"];
  /** Null for the captain and the user, which have no title of their own. */
  readonly title: string | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly state: ResponsibilityHandlerState;
  /** When its current work began. Null while it does none. */
  readonly since: string | null;
  /** When it last did something. */
  readonly activeAt: string;
}

export interface ResponsibilityLiveThreads {
  /** The machine that keeps the list, for handlers that name none. */
  readonly environmentId: EnvironmentId;
  readonly shell: (ref: ScopedThreadRef) => EnvironmentThreadShell | null;
  /** From `responsibilityClockAtom`. */
  readonly now: string;
}

function handlerState(shell: EnvironmentThreadShell | null): ResponsibilityHandlerState {
  if (shell === null) return "unknown";
  switch (resolveThreadListStatus(shell)) {
    case "approval":
    case "input":
    case "action":
      return "asking";
    case "preparing":
    case "working":
    case "waiting":
    // Its captain is dealing with it.
    case "request":
      return "working";
    case "failed":
    case "limited":
      return "failed";
    case "ready":
      return "finished";
    case "connecting":
    case "reconnecting":
    case "offline":
      return "unknown";
  }
}

function responsibilityHandlers(
  { handlers }: Pick<ResponsibilitySummary, "handlers">,
  live: ResponsibilityLiveThreads,
): ReadonlyArray<ResponsibilityHandlerView> {
  return handlers.map((handler): ResponsibilityHandlerView => {
    switch (handler.type) {
      case "thread": {
        const threadRef = {
          environmentId: handler.environmentId ?? live.environmentId,
          threadId: handler.threadId,
        };
        const shell = live.shell(threadRef);
        const state = handlerState(shell);
        return {
          key: scopedThreadKey(threadRef),
          type: "thread",
          title: shell?.title ?? handler.title,
          threadRef,
          state,
          since:
            shell !== null && state === "working" ? resolveThreadWorkingStartedAt(shell) : null,
          activeAt: shell?.updatedAt ?? "",
        };
      }
      case "schedule":
        return {
          key: `schedule:${handler.scheduledTaskId}`,
          type: "schedule",
          title: handler.title,
          threadRef: null,
          state: "unknown",
          since: null,
          activeAt: "",
        };
      case "captain":
      case "user":
        return {
          key: handler.type,
          type: handler.type,
          title: null,
          threadRef: null,
          state: "unknown",
          since: null,
          activeAt: "",
        };
    }
  });
}

/** What the user put off counts as not started until then. */
const liveResponsibilityStatus = (
  entry: Pick<ResponsibilitySummary, "status" | "snoozed">,
  handlers: ReadonlyArray<ResponsibilityHandlerView>,
  now: string,
): Pick<ResponsibilityView, "status" | "snoozedUntil"> => {
  const { snoozed, status } = entry;
  if (isClosedResponsibility(entry)) return { status, snoozedUntil: null };
  if (snoozed !== undefined && isSnoozedResponsibility(entry, now)) {
    return { status: "not_started", snoozedUntil: snoozed.until };
  }
  const isStarted = handlers.some(({ state }) => state === "working" || state === "asking");
  return {
    status: status === "not_started" && isStarted ? "in_progress" : status,
    snoozedUntil: null,
  };
};

export interface ResponsibilityView<Entry extends ResponsibilitySummary = ResponsibilitySummary> {
  readonly entry: Entry;
  readonly status: ResponsibilityStatus;
  /** The user put it off until then. Null otherwise, and once it is back. */
  readonly snoozedUntil: string | null;
  readonly handlers: ReadonlyArray<ResponsibilityHandlerView>;
}

const isMissed = ({ status }: Pick<ResponsibilityView, "status">) => status === "not_picked_up";

/** What the captain missed first, because nobody works on it, then the rest in the user's order. */
export function viewResponsibilities<Entry extends ResponsibilitySummary>(
  entries: ReadonlyArray<Entry>,
  live: ResponsibilityLiveThreads,
): ReadonlyArray<ResponsibilityView<Entry>> {
  return entries
    .map((entry) => {
      const handlers = responsibilityHandlers(entry, live);
      return { entry, ...liveResponsibilityStatus(entry, handlers, live.now), handlers };
    })
    .sort((left, right) => Number(isMissed(right)) - Number(isMissed(left)));
}

function responsibilityStatusText(status: ResponsibilityStatus, resolve: M): string {
  switch (status) {
    case "not_picked_up":
      return resolve(msg("Not picked up yet"));
    case "not_started":
      return resolve(msg("Not started"));
    case "in_progress":
      return resolve(msg("In progress"));
    case "built":
      return resolve(msg("Built, not live yet"));
    case "done":
      return resolve(msg("Done"));
    case "dropped":
      return resolve(msg("Dropped"));
  }
}

export const responsibilityHandlerName = (
  handler: Pick<ResponsibilityHandlerView, "type" | "title">,
  resolve: M,
): string =>
  handler.type === "captain"
    ? resolve(msg("Captain"))
    : handler.type === "user"
      ? resolve(msg("You"))
      : (handler.title ?? resolve(msg("Untitled thread")));

/** Where a click on an entry can lead. */
export type ResponsibilityPlace =
  | {
      readonly type: "thread";
      readonly threadRef: ScopedThreadRef;
      /** Null for a schedule's thread, whose title the list does not know. */
      readonly handler: ResponsibilityHandlerView | null;
    }
  | {
      readonly type: "message";
      readonly threadRef: ScopedThreadRef;
      readonly messageId: MessageId;
      readonly by: "captain" | "user";
      readonly text: string;
      readonly sentAt: string;
    }
  /** The project's main chat, to write about the entry: nothing in it can be shown. */
  | { readonly type: "chat" };

export interface ResponsibilityTarget {
  readonly place: ResponsibilityPlace;
  /** The user goes there to write. */
  readonly answers: boolean;
  /** Something better is gone or out of reach. */
  readonly isFallback: boolean;
}

export interface ResponsibilityReach {
  /** The project's main chat. */
  readonly chatRef: ScopedThreadRef;
  /** A thread on a linked machine can be read from here, but not shown at a message or answered. */
  readonly canOpen: (threadRef: ScopedThreadRef, as: "thread" | "message") => boolean;
  /** The thread a schedule always runs in. Null when it starts new ones, or is gone. */
  readonly scheduleThread: (scheduledTaskId: ScheduledTaskId) => ThreadId | null;
  /** Messages that turned out to be gone. */
  readonly missing?: ReadonlySet<string>;
}

/** What the user last wrote about an entry. */
export function responsibilityRequest(
  entry: ResponsibilitySummary | Responsibility,
  { chatRef }: Pick<ResponsibilityProject, "chatRef">,
): Extract<ResponsibilityPlace, { type: "message" }> | null {
  const source = "sources" in entry ? entry.sources.at(-1) : undefined;
  return source === undefined
    ? null
    : {
        type: "message",
        by: "user",
        threadRef: {
          environmentId: source.environmentId ?? chatRef.environmentId,
          threadId: source.threadId,
        },
        messageId: source.messageId,
        text: source.text,
        sentAt: source.sentAt,
      };
}

/** The status that says where an entry leads, also while it is put off. */
const leadingStatus = ({ entry, status, snoozedUntil }: ResponsibilityView) =>
  snoozedUntil === null ? status : entry.status;

/** Every place that is about an entry, the one to act or look at first. */
function responsibilityPlaces(
  view: ResponsibilityView<ResponsibilitySummary | Responsibility>,
  { chatRef, scheduleThread }: ResponsibilityReach,
): ReadonlyArray<ResponsibilityPlace> {
  const { entry, handlers } = view;
  const { environmentId } = chatRef;
  const threads = (...states: ReadonlyArray<ResponsibilityHandlerState>) =>
    states.flatMap((wanted) =>
      handlers
        .filter(({ threadRef, state }) => threadRef !== null && state === wanted)
        .sort((left, right) => right.activeAt.localeCompare(left.activeAt))
        .flatMap((handler): ResponsibilityPlace[] =>
          handler.threadRef === null
            ? []
            : [{ type: "thread", threadRef: handler.threadRef, handler }],
        ),
    );
  const message = "message" in entry ? entry.message : undefined;
  const said: ResponsibilityPlace[] =
    message === undefined
      ? []
      : [
          {
            type: "message",
            by: "captain",
            threadRef: {
              environmentId: message.environmentId ?? environmentId,
              threadId: message.threadId,
            },
            messageId: message.messageId,
            text: message.text,
            sentAt: message.sentAt,
          },
        ];
  const request = responsibilityRequest(entry, { chatRef });
  const asked: ResponsibilityPlace[] = request === null ? [] : [request];
  const chat: ResponsibilityPlace = { type: "chat" };
  switch (leadingStatus(view)) {
    case "not_picked_up":
      return [...asked, chat];
    case "not_started":
      return [
        ...threads("asking", "working"),
        ...said,
        ...asked,
        ...threads("unknown", "finished"),
        chat,
      ];
    case "in_progress": {
      const runs = entry.handlers.flatMap((handler): ResponsibilityPlace[] => {
        const threadId =
          handler.type === "schedule" ? scheduleThread(handler.scheduledTaskId) : null;
        // One that runs in the main chat says there what it found, which is the message.
        return threadId === null || threadId === chatRef.threadId
          ? []
          : [{ type: "thread", threadRef: { environmentId, threadId }, handler: null }];
      });
      return [
        // Its card is in there.
        ...threads("asking", "working"),
        ...runs,
        ...threads("unknown"),
        ...said,
        ...threads("failed", "finished"),
        ...asked,
        chat,
      ];
    }
    case "built":
    case "done": {
      const over = threads("finished", "failed", "unknown", "working", "asking");
      const reported = message?.status === "built" || message?.status === "done";
      return reported ? [...said, ...over, ...asked, chat] : [...over, ...said, ...asked, chat];
    }
    case "dropped":
      return [...said, ...asked, ...threads("finished", "failed", "unknown", "working"), chat];
  }
}

/** Where a click on an entry leads: the best place about it that can be opened. */
export function responsibilityTarget(
  view: ResponsibilityView<ResponsibilitySummary | Responsibility>,
  reach: ResponsibilityReach,
): ResponsibilityTarget {
  const places = responsibilityPlaces(view, reach);
  const index = places.findIndex(
    (place) =>
      place.type === "chat" ||
      ((place.type !== "message" || reach.missing?.has(place.messageId) !== true) &&
        (scopedThreadKey(place.threadRef) === scopedThreadKey(reach.chatRef) ||
          reach.canOpen(place.threadRef, place.type))),
  );
  const status = leadingStatus(view);
  return {
    place: places[index] ?? { type: "chat" },
    answers: status === "not_picked_up",
    isFallback: index > 0,
  };
}

const BARE_OPENING = /^“.*”:$/su;

/**
 * The chat's draft once a click on an entry led there. Without a message or thread to show, it
 * names the entry, or the click would seem to do nothing. `title` is null when there is one. What
 * the user wrote stays as it is.
 */
export function responsibilityDraft(draft: string, title: string | null): string {
  const text = draft.trim();
  const isUntouched = text === "" || BARE_OPENING.test(text);
  if (!isUntouched) return draft;
  return title === null ? "" : `“${title}”: `;
}

export interface ResponsibilityLine {
  readonly text: string;
  /** When what it leads to was said. */
  readonly at: string | null;
  /** When the work it leads to began. */
  readonly since: string | null;
  /** When what the user put off comes back, which goes first. The text can be empty then. */
  readonly until: string | null;
}

/** The line under an entry's title: what the user has to do, or else where a click leads. */
export function responsibilityLine(
  { entry, status, snoozedUntil }: ResponsibilityView<ResponsibilitySummary | Responsibility>,
  { place }: ResponsibilityTarget,
  resolve: M,
): ResponsibilityLine {
  const handler = place.type === "thread" ? place.handler : null;
  const plain = (text: string) => ({ text, at: null, since: null, until: null });
  const { note } = "history" in entry ? entry : { note: undefined };
  if (snoozedUntil !== null) {
    return { ...plain(note ?? ""), until: snoozedUntil };
  }
  if (status === "not_picked_up") {
    return plain(resolve(msg("The captain missed this. Write to it again.")));
  }
  const lead = (): ResponsibilityLine => {
    if (place.type === "chat") return plain(resolve(msg("Write to the captain about this")));
    if (place.type === "message") {
      const text = place.text.replace(/\s+/gu, " ").trim();
      return {
        text:
          place.by === "captain"
            ? resolve(msg`Captain: ${{ text }}`)
            : resolve(msg`You: ${{ text }}`),
        at: place.sentAt,
        since: null,
        until: null,
      };
    }
    if (handler === null) return plain(resolve(msg("Latest run")));
    const title = responsibilityHandlerName(handler, resolve);
    return {
      text: handler.state === "failed" ? resolve(msg`Stopped: ${{ title }}`) : title,
      at: null,
      since: handler.since,
      until: null,
    };
  };
  const line = lead();
  // The headings say the rest.
  return status === "built" || status === "dropped"
    ? { ...line, text: `${responsibilityStatusText(status, resolve)} · ${line.text}` }
    : line;
}

/**
 * What "Move up" and "Move down" act on: the entries right above and below in the panel. A heading
 * ends the reach, because an entry's section follows from its state and not from its place.
 */
export function responsibilityNeighbors(
  items: ReadonlyArray<ResponsibilityPanelItem>,
  key: string,
): { readonly up: string | null; readonly down: string | null } {
  const index = items.findIndex((item) => item.key === key);
  const own = items[index];
  const entryAt = (at: number) => {
    const item = items[at];
    // Every project keeps its own order.
    return own?.type === "entry" && item?.type === "entry" && item.project.key === own.project.key
      ? item.view.entry.id
      : null;
  };
  return { up: entryAt(index - 1), down: entryAt(index + 1) };
}

export const responsibilityThreadTitle = (row: ThreadSubagentOverviewRow): string =>
  formatSubagentDisplayTitle(
    row.childShell?.title ?? row.subagent?.title ?? promptTitle(row.subagent?.prompt ?? "") ?? "",
  );

const RESPONSIBILITY_PANEL_SECTIONS = [
  "inProgress",
  "later",
  "standing",
  "threads",
  "finished",
] as const;
export type ResponsibilityPanelSection = (typeof RESPONSIBILITY_PANEL_SECTIONS)[number];

/** The project a row belongs to. A panel can show several. */
export interface ResponsibilityProject {
  readonly key: string;
  readonly name: string;
  readonly slug: string;
  /** Its main chat, on the machine that keeps its list. */
  readonly chatRef: ScopedThreadRef;
}

/** What a panel knows about one project in its scope. */
export interface ResponsibilitySource<
  Entry extends ResponsibilitySummary | Responsibility = ResponsibilitySummary | Responsibility,
> {
  readonly project: ResponsibilityProject;
  /** Slugs of the projects in the panel that this one is under. */
  readonly over?: ReadonlySet<string>;
  readonly entries: ReadonlyArray<Entry>;
  readonly live: ResponsibilityLiveThreads;
  /** The captain's threads, each above those it runs. */
  readonly rows: ReadonlyArray<ThreadSubagentOverviewRow>;
}

export type ResponsibilityPanelItem<
  Entry extends ResponsibilitySummary = ResponsibilitySummary | Responsibility,
> =
  | { readonly type: "section"; readonly key: string; readonly section: ResponsibilityPanelSection }
  | {
      readonly type: "entry";
      readonly key: string;
      readonly project: ResponsibilityProject;
      readonly view: ResponsibilityView<Entry>;
    }
  | {
      readonly type: "thread";
      readonly key: string;
      readonly project: ResponsibilityProject;
      readonly row: ThreadSubagentOverviewRow;
      readonly group: CaptainThreadGroup;
    };

export interface ResponsibilityPanelModel<Entry extends ResponsibilitySummary> {
  /** Every row with the headings between them, in the order the panel lists them. */
  readonly items: ReadonlyArray<ResponsibilityPanelItem<Entry>>;
  /** Of every project in the panel, whatever the search leaves. */
  readonly inProgress: number;
}

const sectionOf = ({
  entry,
  status,
  snoozedUntil,
}: ResponsibilityView): ResponsibilityPanelSection =>
  isClosedResponsibility({ status })
    ? "finished"
    : snoozedUntil !== null
      ? "later"
      : // On top of what is open, whatever it is.
        status === "not_picked_up"
        ? "inProgress"
        : entry.kind !== "task"
          ? "standing"
          : status === "in_progress"
            ? "inProgress"
            : "later";

const matchesEntry = (entry: ResponsibilitySummary | Responsibility, query: string) =>
  [
    entry.title,
    ...("sources" in entry
      ? [entry.note ?? "", entry.message?.text ?? "", ...entry.sources.map(({ text }) => text)]
      : []),
  ].some((text) => foldSearchQuery(text).includes(query));

const endedAtMs = ({ completedAt, updatedAt }: ThreadSubagentOverviewRow) => {
  const at = completedAt ?? updatedAt;
  return at === null ? 0 : DateTime.toEpochMillis(at);
};

/**
 * One ordered list over any number of projects. A thread shows by itself only while it works on
 * something no open entry of its project accounts for. A project without entries
 * lists all its threads, and a search finds every thread too.
 */
export function responsibilityPanel<Entry extends ResponsibilitySummary | Responsibility>(input: {
  readonly sources: ReadonlyArray<ResponsibilitySource<Entry>>;
  readonly query: string;
}): ResponsibilityPanelModel<Entry> {
  const query = foldSearchQuery(input.query);
  type Item = ResponsibilityPanelItem<Entry>;
  const sections = new Map<ResponsibilityPanelSection, Item[]>(
    RESPONSIBILITY_PANEL_SECTIONS.map((section) => [section, []]),
  );
  let inProgress = 0;
  const finished: { readonly item: Item; readonly at: number }[] = [];
  const listed = input.sources.map((source) => ({
    ...source,
    views: viewResponsibilities(source.entries, source.live),
  }));
  /** The projects with an open entry that names a thread. */
  const naming = new Map<string, Set<string>>();
  for (const { project, views } of listed) {
    for (const view of views) {
      if (isClosedResponsibility(view)) continue;
      for (const { threadRef } of view.handlers) {
        if (threadRef === null) continue;
        const key = threadKey(threadRef);
        naming.set(key, (naming.get(key) ?? new Set<string>()).add(project.key));
      }
    }
  }
  const overOf = new Map(listed.map(({ project, over }) => [project.key, over]));
  /** Work lives in the project that does it, so a copy further up gives way. */
  const isCopy = (project: ResponsibilityProject, view: ResponsibilityView) =>
    !isClosedResponsibility(view) &&
    view.handlers.some(
      ({ threadRef }) =>
        threadRef !== null &&
        [...(naming.get(threadKey(threadRef)) ?? [])].some(
          (key) => overOf.get(key)?.has(project.slug) === true,
        ),
    );
  const shown = new Set<string>();
  for (const { project, over, entries, live, rows, views } of listed) {
    for (const view of views) {
      if (isCopy(project, view)) continue;
      const section = sectionOf(view);
      if (section === "inProgress" && !isMissed(view)) inProgress += 1;
      const { entry } = view;
      if (query !== "" && !matchesEntry(entry, query)) continue;
      const item: Item = { type: "entry", key: `${project.key}:${entry.id}`, project, view };
      if (section === "finished") {
        const closedAt = "closedAt" in entry ? entry.closedAt : undefined;
        finished.push({ item, at: Date.parse(closedAt ?? entry.updatedAt) });
      } else sections.get(section)!.push(item);
    }

    const isNamed = (row: ThreadSubagentOverviewRow) => {
      const key = captainRowThreadKey(row, live.environmentId);
      return key !== null && naming.has(key);
    };
    // A thread run by a named one works on the same thing.
    const covered = new Set<string>();
    for (const row of rows) {
      if ((isNamed(row) || covered.has(row.parentThreadId)) && row.childThreadId !== null) {
        covered.add(row.childThreadId);
      }
    }
    const hasList = entries.length > 0;
    for (const [group, members] of groupCaptainThreads(rows)) {
      const isLive = group === "working" || group === "waiting";
      for (const row of members) {
        const rowKey = captainRowThreadKey(row, live.environmentId);
        if (rowKey !== null && shown.has(rowKey)) continue;
        if (rowKey !== null) shown.add(rowKey);
        const loose = !isNamed(row) && !covered.has(row.parentThreadId);
        if (isLive && !hasList) inProgress += 1;
        const key = `${project.key}:thread:${row.key}`;
        const item: Item = { type: "thread", key, project, row, group };
        if (query !== "") {
          if (foldSearchQuery(responsibilityThreadTitle(row)).includes(query)) {
            sections.get("threads")!.push(item);
          }
        } else if (isLive) {
          if (loose) sections.get(hasList ? "threads" : "inProgress")!.push(item);
        } else if (!hasList && !over?.size) {
          finished.push({ item, at: endedAtMs(row) });
        }
      }
    }
  }
  sections
    .get("finished")!
    .push(...finished.sort((left, right) => right.at - left.at).map(({ item }) => item));

  return {
    items: RESPONSIBILITY_PANEL_SECTIONS.flatMap((section) => {
      const members = sections.get(section)!;
      return members.length === 0
        ? []
        : [{ type: "section" as const, key: `section:${section}`, section }, ...members];
    }),
    inProgress,
  };
}

export function responsibilitySectionText(section: ResponsibilityPanelSection, resolve: M): string {
  switch (section) {
    case "inProgress":
      return resolve(msg("In progress"));
    case "later":
      return resolve(msg("Coming up"));
    case "standing":
      return resolve(msg("Recurring"));
    case "threads":
      return resolve(msg("Other threads"));
    case "finished":
      return resolve(msg("Finished"));
  }
}

/** The panel's title: what goes on in the project now. */
export const responsibilityPanelTitle = (
  { inProgress }: Pick<ResponsibilityPanelModel<ResponsibilitySummary>, "inProgress">,
  resolve: M,
): string =>
  inProgress > 0
    ? resolve(msg`${{ inProgress }} in progress`)
    : resolve(msg("Nothing in progress"));

export interface ResponsibilityScope {
  readonly project: TopicProject;
  readonly chatRef: ScopedThreadRef;
  /** Slugs of the projects in the panel that this one is under. */
  readonly over: ReadonlySet<string>;
  /** For a project outside the panel: only its entries that also show in one of these. */
  readonly onlyIn: ReadonlySet<string> | null;
}

/**
 * What the panel of a project covers: the project, every one under it, and what else shows in any of
 * them. Each project is there once, however many ways lead to it.
 */
export function responsibilityScope(
  arrangement: TopicProjectArrangement,
  slug: string,
  mainChat: (project: TopicProject) => ScopedThreadRef | null,
): ReadonlyArray<ResponsibilityScope> {
  const branch = topicProjectBranch(arrangement, slug);
  const inside = new Set(branch.map((project) => project.slug));
  const graph = topicProjectGraph(
    arrangement.projects.map((project) => project.slug),
    arrangement.nesting,
  );
  return [...branch, ...arrangement.projects].flatMap((project, index) => {
    const isOwn = index < branch.length;
    if (!isOwn && inside.has(project.slug)) return [];
    const chatRef = mainChat(project);
    if (chatRef === null) return [];
    const { responsibilities, workDone } = responsibilityCopy(project, chatRef).project;
    const linkedTo = [...(responsibilities?.linkedTo ?? []), ...(workDone?.linkedTo ?? [])];
    if (!isOwn && !linkedTo.some((other) => inside.has(other))) return [];
    return [
      {
        project,
        chatRef,
        over: new Set(topicProjectsOver(graph, project.slug).filter((other) => inside.has(other))),
        onlyIn: isOwn ? null : inside,
      },
    ];
  });
}
