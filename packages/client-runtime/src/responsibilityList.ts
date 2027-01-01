import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Responsibility, ResponsibilitySummary } from "@t3tools/contracts/responsibility";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { M } from "gt-i18n";

import { scopedThreadKey } from "./environment/scoped.ts";
import {
  responsibilityCopy,
  responsibilityHandlerName,
  type ResponsibilityPanelItem,
  type ResponsibilityPlace,
  type ResponsibilityReach,
  type ResponsibilityScope,
  type ResponsibilitySource,
  responsibilityTarget,
} from "./responsibilities.ts";
import type { MessageToKeep } from "./state/messageOpeningKeeper.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { subagentThreadTarget, type SubagentThreadTarget } from "./state/threadSubagents.ts";
import type { ThreadFamilyRead } from "./state/threads.ts";
import { requestThreadMessageJump } from "./threadMessageJump.ts";

type ResponsibilityEntry = ResponsibilitySummary | Responsibility;

/** One project of a list, with what its machine and this app's connections say about it. */
export interface LoadedResponsibilities extends ResponsibilitySource {
  readonly familyRead: ThreadFamilyRead;
  readonly reach: ResponsibilityReach;
  readonly canEdit: boolean;
  /** False while its machine is away, when this is what it last said. */
  readonly isConnected: boolean;
  /** For a project outside the list: only what also shows in one of these. */
  readonly onlyIn: ReadonlySet<string> | null;
  /** The captain or one of its threads works. */
  readonly isBusy: boolean;
  /** How a thread opens: in place, or read through the machine that links to its own. */
  readonly targetOf: (threadRef: ScopedThreadRef) => SubagentThreadTarget;
}

const NO_ENTRIES: ReadonlyArray<ResponsibilityEntry> = [];

/** The project's copy on that machine, and whether it has a list whose details are worth reading. */
export function responsibilityListOf({ project, chatRef }: ResponsibilityScope) {
  const { slug, responsibilities: overview } = responsibilityCopy(project, chatRef).project;
  return {
    slug,
    open:
      overview !== undefined && overview.open.length + overview.closedCount > 0
        ? overview.open
        : null,
  };
}

/** What of a project's list shows. What is open is known at once, so it is never empty meanwhile. */
export function shownResponsibilities(
  open: ReadonlyArray<ResponsibilitySummary> | null,
  full: ReadonlyArray<Responsibility> | null,
  onlyIn: ReadonlySet<string> | null,
): ReadonlyArray<ResponsibilityEntry> {
  const all = open === null ? NO_ENTRIES : (full ?? open);
  return onlyIn === null
    ? all
    : all.filter(({ alsoIn }) => alsoIn?.some((slug) => onlyIn.has(slug)));
}

/** The messages behind the entries, latest first, to keep ready to open. */
export const responsibilityMessages = (
  entries: ReadonlyArray<ResponsibilityEntry>,
  environmentId: EnvironmentId,
): ReadonlyArray<MessageToKeep> =>
  [...entries]
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .flatMap((entry) =>
      "message" in entry && entry.message
        ? [
            {
              threadRef: { environmentId, threadId: entry.message.threadId },
              messageId: entry.message.messageId,
            },
          ]
        : [],
    );

export const hasScheduledResponsibility = (entries: ReadonlyArray<ResponsibilityEntry>): boolean =>
  entries.some(({ handlers }) => handlers.some(({ type }) => type === "schedule"));

/** The way delegated work names its thread, which is how this app finds it on another machine. */
const asSubagent = (ref: ScopedThreadRef, environmentId: EnvironmentId) =>
  ref.environmentId === environmentId
    ? { childThreadId: ref.threadId }
    : { childThreadId: null, remoteChild: { ...ref, label: "" } };

/** The threads that entries name on a machine, for the connections and links to those. */
export const responsibilitySubagents = (
  entries: ReadonlyArray<ResponsibilityEntry>,
  environmentId: EnvironmentId,
) =>
  entries.flatMap((entry) => {
    const named: { threadId: ThreadId; environmentId?: EnvironmentId }[] = [
      ...entry.handlers.flatMap((handler) => (handler.type === "thread" ? [handler] : [])),
      ...("sources" in entry ? entry.sources : []),
      ...("sources" in entry && entry.message !== undefined ? [entry.message] : []),
    ];
    return named.flatMap(({ environmentId: at, threadId }) =>
      at === undefined ? [] : [asSubagent({ environmentId: at, threadId }, environmentId)],
    );
  });

export function loadedResponsibilities(
  { project, chatRef, onlyIn, over }: ResponsibilityScope,
  input: Pick<LoadedResponsibilities, "familyRead" | "canEdit" | "isConnected"> & {
    readonly entries: ReadonlyArray<ResponsibilityEntry>;
    readonly rows: LoadedResponsibilities["rows"];
    readonly now: LoadedResponsibilities["live"]["now"];
    /** By scoped key. Null for a thread that is not there. */
    readonly shells: ReadonlyMap<string, EnvironmentThreadShell | null>;
    readonly captainWorks: boolean;
    readonly schedules:
      | ReadonlyArray<Pick<ScheduledTask, "id" | "threadId" | "threadMode">>
      | undefined;
    readonly ownConnection: (
      environmentId: EnvironmentId,
    ) => { readonly connected: boolean } | undefined;
    readonly isLinked: (environmentId: EnvironmentId) => boolean;
  },
): LoadedResponsibilities {
  const { environmentId } = chatRef;
  const { entries, familyRead, isLinked, ownConnection, rows, schedules, shells } = input;
  return {
    project: {
      key: scopedThreadKey(chatRef),
      name: project.name,
      slug: responsibilityCopy(project, chatRef).project.slug,
      chatRef,
    },
    entries,
    live: {
      environmentId,
      now: input.now,
      shell: (ref) => shells.get(scopedThreadKey(ref)) ?? null,
    },
    over,
    // What else its captain runs shows with its own project.
    rows: onlyIn === null ? rows : [],
    familyRead,
    canEdit: input.canEdit,
    isConnected: input.isConnected,
    onlyIn,
    isBusy: input.captainWorks || rows.some(({ active }) => active),
    targetOf: (ref) =>
      subagentThreadTarget(
        asSubagent(ref, environmentId),
        environmentId,
        ownConnection,
        isLinked,
      ) ?? ref,
    reach: {
      chatRef,
      canOpen: (ref, as) =>
        ref.environmentId === environmentId
          ? // Its chat stays readable without being one of the project's threads, and finished
            // threads are missing until the family has loaded.
            as === "message" ||
            familyRead !== "settled" ||
            shells.get(scopedThreadKey(ref)) !== null
          : ownConnection(ref.environmentId)?.connected === true ||
            (as === "thread" && isLinked(ref.environmentId)),
      scheduleThread: (id) => {
        const task = schedules?.find((candidate) => candidate.id === id);
        return task === undefined || task.threadMode === "new_thread" ? null : task.threadId;
      },
    },
  };
}

type JumpOptions = NonNullable<Parameters<typeof requestThreadMessageJump>[2]>;
type EntryItem = Extract<ResponsibilityPanelItem, { readonly type: "entry" }>;
type MessagePlace = Extract<ResponsibilityPlace, { readonly type: "message" }>;

/** How an app lets the user answer in the chat that opens. */
export interface ResponsibilityReply {
  /** Whatever an earlier tap tied to the draft is not what this one is about. */
  readonly close: () => void;
  /** With the message to answer, or null to write about `about`. */
  readonly request: (
    threadKey: string,
    place: MessagePlace | null,
    options: {
      readonly view: string | null;
      readonly raisesKeyboard: boolean;
      readonly about?: string;
    },
  ) => void;
  readonly cancel: () => void;
}

/** Begins going somewhere. What that gives tells whether the user is still on the way there. */
export function createVisits(): () => () => boolean {
  let latest = 0;
  return () => {
    const visit = (latest += 1);
    return () => visit === latest;
  };
}

/** Takes the user to where an entry can be acted on or looked at. */
export function createResponsibilityOpener(input: {
  readonly m: M;
  /** The chat stays beside the list, where a raised keyboard would only be in the way. */
  readonly isBeside: boolean;
  readonly openThread: (target: SubagentThreadTarget, title: string | null) => void;
  /** Shows a chat, then calls back with the key of its page. */
  readonly openChat: (threadRef: ScopedThreadRef, then: (view: string | undefined) => void) => void;
  readonly reply: ResponsibilityReply;
  /** From `createVisits`, for as long as the list is mounted. */
  readonly beginVisit: () => () => boolean;
  /** The messages that turned out to be gone. Rows then say where they lead instead. */
  readonly missing: ReadonlySet<string>;
  readonly setMissing: (missing: ReadonlySet<string>) => void;
}) {
  const { m, openChat, openThread, reply } = input;

  const openPlace = (
    place: ResponsibilityPlace,
    source: Pick<LoadedResponsibilities, "project" | "targetOf">,
    answers: boolean,
    { title, note }: Pick<Responsibility, "title"> & Partial<Pick<Responsibility, "note">>,
    jump: JumpOptions = {},
  ) => {
    reply.close();
    const isLatest = input.beginVisit();
    if (place.type === "thread") {
      const name = place.handler === null ? null : responsibilityHandlerName(place.handler, m);
      openThread(source.targetOf(place.threadRef), name);
      return;
    }
    const threadRef = place.type === "chat" ? source.project.chatRef : place.threadRef;
    const key = scopedThreadKey(threadRef);
    openChat(threadRef, (view) => {
      // A message that turned out to be gone has sent the user elsewhere by then.
      if (!isLatest()) return;
      const answer = { view: view ?? null, raisesKeyboard: !input.isBeside };
      if (place.type === "chat") {
        reply.request(key, null, { ...answer, about: title });
        return;
      }
      requestThreadMessageJump(key, place.messageId, {
        ...jump,
        view,
        known: { messageId: place.messageId, text: place.text, at: place.sentAt, by: place.by },
        ...(place.by === "captain" && note !== undefined ? { about: { title, note } } : {}),
      });
      if (answers) reply.request(key, place, answer);
    });
  };

  const open = (
    { view }: Pick<EntryItem, "view">,
    source: LoadedResponsibilities,
    gone: ReadonlySet<string> = input.missing,
  ) => {
    const { place, answers, isFallback } = responsibilityTarget(view, {
      ...source.reach,
      missing: gone,
    });
    openPlace(place, source, answers, view.entry, {
      isFallback,
      onMissing: () => {
        if (place.type !== "message") return;
        // The next place asks again if it is one to answer in.
        reply.cancel();
        reply.close();
        const now = new Set(gone).add(place.messageId);
        input.setMissing(now);
        open({ view }, source, now);
      },
    });
  };

  return { open, openPlace };
}
