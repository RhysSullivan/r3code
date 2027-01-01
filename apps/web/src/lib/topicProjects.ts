import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type ResponsibilityScope,
  responsibilityScope,
} from "@t3tools/client-runtime/responsibilities";
import { subscribeTopicProjectChanges } from "@t3tools/client-runtime/rpc";
import { persistQuery } from "@t3tools/client-runtime/state/query-persistence";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  type AtomCommand,
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  planTopicProjectEverything,
  planTopicProjectNest,
  planTopicProjectRemoval,
  type TopicProjectArrangement,
  type TopicProjectArrangementChange,
  topicProjectHomes,
  type TopicProjectMove,
  withoutTopicProjectNesting,
} from "@t3tools/client-runtime/topic-project-tree";
import {
  findProjectForThread,
  indexTopicProjectThreadsById,
  mergeTopicProjects,
  orderTopicProjectHosts,
  topicProjectNestingWrites,
  topicProjectOrderWrites,
  topicProjectMainChatRef,
  type TopicProject,
  type TopicProjectHost,
  type TopicProjectMembership,
  withoutTopicProjectPlaces,
} from "@t3tools/client-runtime/topic-projects";
import type { ActivityChange } from "@t3tools/contracts/activityChange";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ResponsibilityUserChange } from "@t3tools/contracts/responsibility";
import type { WorkDoneSeenRequest } from "@t3tools/contracts/workDone";
import { type WorkDoneList, WorkDonePage } from "@t3tools/contracts/workDoneEntry";
import {
  mergeTopicProjectNestings,
  mergeTopicProjectOrders,
  NO_TOPIC_PROJECT_NESTING,
  TopicProjectConflictError,
  type TopicProjectCreatePayload,
  type TopicProjectDocKind,
  type TopicProjectDocWriteRequest,
  TopicProjectExistsError,
  type TopicProjectInstructionsWriteRequest,
  TopicProjectInvalidError,
  type TopicProjectListItem,
  TopicProjectListResult,
  type TopicProjectMemoryWriteRequest,
  type TopicProjectNesting,
  TopicProjectNotFoundError,
  type TopicProjectOrder,
  TopicProjectResponsibilityNotFoundError,
  type TopicProjectThreadRequest,
  TopicProjectTooLargeError,
  type TopicProjectUpdateRequest,
} from "@t3tools/contracts/topicProject";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as HttpClient from "effect/http/HttpClient";
import * as Atom from "effect/reactivity/Atom";
import { msg, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import type { MessageResolver } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useQuietThreadShells, useServerConfigEnvironmentIds } from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { environmentQueryDataAtom, useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

const REQUEST_TIMEOUT_MS = 15_000;
// A document can be 30 MB, which takes a while over a tunnel.
const UPLOAD_TIMEOUT_MS = 120_000;
// Agents edit the same files, so open views follow along.
const REFRESH_MS = 60_000;

const TopicProjectError = Schema.Union([
  TopicProjectNotFoundError,
  TopicProjectInvalidError,
  TopicProjectExistsError,
  TopicProjectConflictError,
  TopicProjectResponsibilityNotFoundError,
  TopicProjectTooLargeError,
]);
const isTopicProjectError = Schema.is(TopicProjectError);
export const isTopicProjectConflict = Schema.is(TopicProjectConflictError);
export const isTopicProjectNotFound = Schema.is(TopicProjectNotFoundError);

const send = <A, E, R>(
  input: Parameters<typeof executeConnectedEnvironmentHttpRequest<"topicProjects", A, E, R>>[0],
) =>
  executeConnectedEnvironmentHttpRequest<"topicProjects", A, E, R>(input).pipe(
    // The shared client only knows the errors every endpoint has and wraps the rest.
    Effect.catchTags({
      RemoteEnvironmentAuthFetchError: (error) =>
        Effect.fail(isTopicProjectError(error.cause) ? error.cause : error),
    }),
  );

interface SlugInput {
  readonly slug: string;
}
type WithSlug<T> = T & SlugInput;

const TopicProjectList = Schema.Struct({
  /** False on a server from before topic projects. */
  supported: Schema.Boolean,
  ...TopicProjectListResult.fields,
});
export type TopicProjectList = typeof TopicProjectList.Type;
const UNSUPPORTED: TopicProjectList = { supported: false, projects: [] };

export const requestTopicProjects = send({
  group: "topicProjects",
  method: "GET",
  url: (urls) => urls.list(),
  timeoutMs: REQUEST_TIMEOUT_MS,
  request: ({ client, headers }) => client.list({ headers }),
}).pipe(
  Effect.map((result): TopicProjectList => ({ supported: true, ...result })),
  Effect.catchTags({
    RemoteEnvironmentAuthUndeclaredStatusError: (error) =>
      error.status === 404 ? Effect.succeed(UNSUPPORTED) : Effect.fail(error),
    // An older server can answer an unknown path with the web app's page.
    RemoteEnvironmentAuthInvalidJsonError: () => Effect.succeed(UNSUPPORTED),
  }),
);

const requestTopicProject = ({ slug }: SlugInput) =>
  send({
    group: "topicProjects",
    method: "GET",
    url: (urls) => urls.get({ params: { slug } }),
    timeoutMs: REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) => client.get({ headers, params: { slug } }),
  });

export interface TopicProjectDocTarget extends SlugInput {
  readonly kind: TopicProjectDocKind;
  readonly fileName: string;
}

const requestTopicProjectDoc = (params: TopicProjectDocTarget) =>
  send({
    group: "topicProjects",
    method: "GET",
    url: (urls) => urls.readDoc({ params }),
    timeoutMs: REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) => client.readDoc({ headers, params }),
  });

export const requestWriteTopicProjectInstructions = ({
  slug,
  ...payload
}: WithSlug<TopicProjectInstructionsWriteRequest>) =>
  send({
    group: "topicProjects",
    method: "PUT",
    url: (urls) => urls.writeInstructions({ params: { slug } }),
    timeoutMs: REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) =>
      client.writeInstructions({ headers, params: { slug }, payload }),
  });

const listAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:topic-projects",
  execute: (_input: Record<string, never>) => requestTopicProjects,
  // A machine that is away keeps its projects in the list, also after a reload.
  persistence: persistQuery(TopicProjectList),
  refreshIntervalMs: REFRESH_MS,
});
export const topicProjectListAtom = (environmentId: EnvironmentId) =>
  listAtom({ environmentId, input: {} });

export const topicProjectDetailAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:topic-project",
  execute: requestTopicProject,
  refreshIntervalMs: REFRESH_MS,
});

const changesAtom = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:topic-project-changes",
  subscribe: (input: Record<string, never>) => subscribeTopicProjectChanges(input),
});
const topicProjectChangesAtom = environmentAtomList("web-topic-project-changes", (environmentId) =>
  changesAtom({ environmentId, input: {} }),
);

/** Moves on each time a machine says that one project's lists changed. */
const projectRevisionAtom = Atom.family((key: string) => {
  const [environmentId, slug] = key.split("\n") as [EnvironmentId, string];
  let revision = 0;
  return Atom.make((get) => {
    const change = get(changesAtom({ environmentId, input: {} }));
    if (AsyncResult.isSuccess(change) && change.value.slug === slug) {
      revision = change.value.revision;
    }
    return revision;
  }).pipe(Atom.withLabel(`web:topic-project-revision:${key}`));
});

const topicProjectResponsibilitiesAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:topic-project-responsibilities",
  execute: ({ slug }: SlugInput) =>
    send({
      group: "topicProjects",
      method: "GET",
      url: (urls) => urls.responsibilities({ params: { slug } }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.responsibilities({ headers, params: { slug } }),
    }),
  refreshIntervalMs: REFRESH_MS,
  refreshTrigger: ({ environmentId, input }) =>
    projectRevisionAtom(`${environmentId}\n${input.slug}`),
});

export const topicProjectWorkDoneAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:topic-project-work-done",
  execute: ({
    slug,
    ...query
  }: SlugInput & { readonly before?: string; readonly list?: WorkDoneList }) =>
    send({
      group: "topicProjects",
      method: "GET",
      url: (urls) => urls.workDone({ params: { slug }, query }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.workDone({ headers, params: { slug }, query }),
    }),
  // A machine that is away keeps what it finished on screen, also after a reload.
  persistence: persistQuery(WorkDonePage, { isForAway: true }),
  refreshIntervalMs: REFRESH_MS,
  refreshTrigger: ({ environmentId, input }) =>
    projectRevisionAtom(`${environmentId}\n${input.slug}`),
});

export const topicProjectDocAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:topic-project-doc",
  execute: requestTopicProjectDoc,
  staleTimeMs: 0,
});

/** Reads the lists again after every change, also a refused one, which means they were stale. */
function mutation<Input extends object, A, E>(
  label: string,
  request: (
    input: Input,
  ) => Effect.Effect<A, E, EnvironmentSupervisor.EnvironmentSupervisor | HttpClient.HttpClient>,
) {
  return createEnvironmentCommand(connectionAtomRuntime, {
    label: `environment-data:server:topic-projects:${label}`,
    execute: (input: Input, registry, environmentId) =>
      request(input).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            registry.refresh(topicProjectListAtom(environmentId));
            if ("slug" in input && typeof input.slug === "string") {
              const target = { environmentId, input: { slug: input.slug } };
              registry.refresh(topicProjectDetailAtom(target));
              registry.refresh(topicProjectResponsibilitiesAtom(target));
            }
          }),
        ),
      ),
  });
}

export const topicProjectCommands = {
  /** A fresh copy to edit, past any cached one. */
  read: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:server:topic-projects:read",
    execute: requestTopicProject,
  }),
  reorder: mutation("reorder", (payload: TopicProjectOrder) =>
    send({
      group: "topicProjects",
      method: "PUT",
      url: (urls) => urls.reorder(),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.reorder({ headers, payload }),
    }),
  ),
  nest: mutation("nest", (payload: TopicProjectNesting) =>
    send({
      group: "topicProjects",
      method: "PUT",
      url: (urls) => urls.nest(),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.nest({ headers, payload }),
    }),
  ),
  create: mutation("create", (payload: TopicProjectCreatePayload) =>
    send({
      group: "topicProjects",
      method: "POST",
      url: (urls) => urls.create(),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.create({ headers, payload }),
    }),
  ),
  update: mutation("update", ({ slug, ...payload }: WithSlug<TopicProjectUpdateRequest>) =>
    send({
      group: "topicProjects",
      method: "PATCH",
      url: (urls) => urls.update({ params: { slug } }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.update({ headers, params: { slug }, payload }),
    }),
  ),
  remove: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:server:topic-projects:remove",
    execute: ({ slug }: SlugInput, registry, environmentId) =>
      send({
        group: "topicProjects",
        method: "DELETE",
        url: (urls) => urls.remove({ params: { slug } }),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client, headers }) => client.remove({ headers, params: { slug } }),
      }).pipe(
        Effect.ensuring(Effect.sync(() => registry.refresh(topicProjectListAtom(environmentId)))),
      ),
  }),
  writeInstructions: mutation("write-instructions", requestWriteTopicProjectInstructions),
  writeMemory: mutation(
    "write-memory",
    ({ slug, ...payload }: WithSlug<TopicProjectMemoryWriteRequest>) =>
      send({
        group: "topicProjects",
        method: "PUT",
        url: (urls) => urls.writeMemory({ params: { slug } }),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client, headers }) =>
          client.writeMemory({ headers, params: { slug }, payload }),
      }),
  ),
  writeDoc: mutation("write-doc", ({ slug, ...payload }: WithSlug<TopicProjectDocWriteRequest>) =>
    send({
      group: "topicProjects",
      method: "POST",
      url: (urls) => urls.writeDoc({ params: { slug } }),
      timeoutMs: UPLOAD_TIMEOUT_MS,
      request: ({ client, headers }) => client.writeDoc({ headers, params: { slug }, payload }),
    }),
  ),
  removeDoc: mutation("remove-doc", (params: SlugInput & { readonly fileName: string }) =>
    send({
      group: "topicProjects",
      method: "DELETE",
      url: (urls) => urls.removeDoc({ params }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.removeDoc({ headers, params }),
    }),
  ),
  changeResponsibility: mutation(
    "change-responsibility",
    ({ slug, change }: SlugInput & { readonly change: ResponsibilityUserChange }) =>
      send({
        group: "topicProjects",
        method: "POST",
        url: (urls) => urls.changeResponsibility({ params: { slug } }),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client, headers }) =>
          client.changeResponsibility({ headers, params: { slug }, payload: change }),
      }),
  ),
  changeActivity: mutation(
    "change-activity",
    ({ slug, change }: SlugInput & { readonly change: ActivityChange }) =>
      send({
        group: "topicProjects",
        method: "POST",
        url: (urls) => urls.changeActivity({ params: { slug } }),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client, headers }) =>
          client.changeActivity({ headers, params: { slug }, payload: change }),
      }),
  ),
  seeWorkDone: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:server:topic-projects:see-work-done",
    execute: ({ slug, ...payload }: WithSlug<WorkDoneSeenRequest>) =>
      send({
        group: "topicProjects",
        method: "POST",
        url: (urls) => urls.seeWorkDone({ params: { slug } }),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client, headers }) =>
          client.seeWorkDone({ headers, params: { slug }, payload }),
      }),
  }),
  setThread: mutation("set-thread", ({ slug, ...payload }: WithSlug<TopicProjectThreadRequest>) =>
    send({
      group: "topicProjects",
      method: "POST",
      url: (urls) => urls.setThread({ params: { slug } }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.setThread({ headers, params: { slug }, payload }),
    }),
  ),
};

export function topicProjectErrorMessage(error: unknown, m: MessageResolver): string {
  if (isTopicProjectError(error)) {
    switch (error._tag) {
      case "TopicProjectNotFoundError":
        return m(msg("This project or file no longer exists."));
      case "TopicProjectResponsibilityNotFoundError":
        return m(msg("This item is no longer in the list."));
      case "TopicProjectExistsError":
        return m(msg("A project with this name already exists."));
      case "TopicProjectConflictError":
        return m(msg("This file changed since you opened it."));
      case "TopicProjectTooLargeError":
        return error.limit === "doc_bytes"
          ? m(msg("A file can be at most 30 MB."))
          : m(msg("This project has no room left for that file."));
      case "TopicProjectInvalidError":
        return m(msg("Use a plain file name, without folders or a leading dot."));
    }
  }
  return thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
}

/**
 * Runs a project command. Resolves to its value, or to null once a toast has said why it failed.
 */
export function useTopicProjectAction<
  W extends { readonly environmentId: EnvironmentId },
  A extends object,
  E,
>(command: AtomCommand<W, A, E>) {
  const m = useMessages();
  const run = useOrchestrationCommand(command, { reportFailure: false });
  return async (value: W, failureTitle: string): Promise<A | null> => {
    const result = await run(value);
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: topicProjectErrorMessage(squashAtomCommandFailure(result), m),
        }),
      );
    }
    return null;
  };
}

const topicProjectListsAtom = environmentAtomList("web-topic-project-lists", (environmentId) =>
  environmentQueryDataAtom(topicProjectListAtom(environmentId)),
);

/** Reads a project and its machine's list again, for a change an agent made. */
export function refreshTopicProject(environmentId: EnvironmentId, slug: string) {
  appAtomRegistry.refresh(topicProjectListAtom(environmentId));
  appAtomRegistry.refresh(topicProjectDetailAtom({ environmentId, input: { slug } }));
  appAtomRegistry.refresh(topicProjectResponsibilitiesAtom({ environmentId, input: { slug } }));
}

/** The last change each machine told this client about. */
export function useTopicProjectChanges() {
  const environmentIds = [...useServerConfigEnvironmentIds()];
  const changes = useAtomValue(topicProjectChangesAtom(environmentIdsKey(environmentIds)));
  return environmentIds.flatMap((environmentId, index) => {
    const change = changes[index];
    return change !== undefined && AsyncResult.isSuccess(change)
      ? [{ environmentId, ...change.value }]
      : [];
  });
}

export function useProjectResponsibilities(environmentId: EnvironmentId, slug: string | null) {
  return useEnvironmentQuery(
    slug === null ? null : topicProjectResponsibilitiesAtom({ environmentId, input: { slug } }),
  );
}

export interface EnvironmentTopicProjects {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<TopicProjectListItem>;
  /** The user's order as this machine knows it. Absent when its server cannot save one. */
  readonly order?: TopicProjectOrder;
  /** Which projects show under which, in the same way. */
  readonly nesting?: TopicProjectNesting;
}

/** The projects of every environment whose server has them. Servers without them are left out. */
export function useTopicProjects(): ReadonlyArray<EnvironmentTopicProjects> {
  const environmentIds = [...useServerConfigEnvironmentIds()];
  const lists = useAtomValue(topicProjectListsAtom(environmentIdsKey(environmentIds)));
  return environmentIds.flatMap((environmentId, index) => {
    const list = lists[index];
    return list?.supported
      ? [
          {
            environmentId,
            projects: list.projects,
            ...(list.order === undefined ? {} : { order: list.order }),
            ...(list.nesting === undefined ? {} : { nesting: list.nesting }),
          },
        ]
      : [];
  });
}

const NOT_MOVED: TopicProjectArrangementChange = { order: {}, nesting: NO_TOPIC_PROJECT_NESTING };

/** Moves made here, shown until the machines' lists say the same. */
const movedAtom = Atom.make(NOT_MOVED).pipe(
  Atom.keepAlive,
  Atom.withLabel("web:topic-project-moves"),
);

const mergeChanges = (
  changes: ReadonlyArray<Partial<TopicProjectArrangementChange>>,
): TopicProjectArrangementChange => ({
  order: mergeTopicProjectOrders(changes.map(({ order }) => order)),
  nesting: mergeTopicProjectNestings(changes.map(({ nesting }) => nesting)),
});

/** What each connected machine that takes changes from this client knows of the arrangement. */
function useWritableArrangements() {
  const environments = useTopicProjects();
  const connected = useConnectedEnvironmentIds();
  const permitted = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const writable = environments.filter(
    ({ environmentId }) => connected.includes(environmentId) && permitted.has(environmentId),
  );
  return {
    order: new Map(
      writable.flatMap(({ environmentId, order }) =>
        order === undefined ? [] : [[environmentId, order] as const],
      ),
    ),
    nesting: new Map(
      writable.flatMap(({ environmentId, nesting }) =>
        nesting === undefined ? [] : [[environmentId, nesting] as const],
      ),
    ),
  };
}

type WritableArrangements = ReturnType<typeof useWritableArrangements>;

const arrangementWrites = (
  known: WritableArrangements,
  { order, nesting }: TopicProjectArrangementChange,
) => ({
  order: topicProjectOrderWrites(known.order, order),
  nesting: topicProjectNestingWrites(known.nesting, nesting),
});

/** Tells a machine the moves it missed while it was away. */
export function useTopicProjectArrangementSync() {
  const known = useWritableArrangements();
  const writes = arrangementWrites(known, mergeChanges(useTopicProjects()));
  const reorder = useOrchestrationCommand(topicProjectCommands.reorder, { reportFailure: false });
  const nest = useOrchestrationCommand(topicProjectCommands.nest, { reportFailure: false });
  const send = useEffectEvent(() => {
    for (const write of writes.order) void reorder(write);
    for (const write of writes.nesting) void nest(write);
  });
  // By content: every answer reads the lists again, and a machine that refuses must not be asked in a loop.
  const missing = writes.order.length + writes.nesting.length === 0 ? null : JSON.stringify(writes);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- machines do not tell each other how projects are arranged, so a client that sees several carries it over
  useEffect(() => {
    if (missing !== null) send();
  }, [missing]);
}

/** Every project with the user's order and what shows under what, from every machine that knows. */
export function useTopicProjectArrangement(
  excludedEnvironmentIds?: ReadonlySet<EnvironmentId>,
): TopicProjectArrangement {
  const environments = useTopicProjects();
  const orderedHosts = useTopicProjectHosts(excludedEnvironmentIds);
  const { order, nesting } = mergeChanges([...environments, useAtomValue(movedAtom)]);
  const lists = new Map(
    environments.map(({ environmentId, projects }) => [environmentId, projects] as const),
  );
  return { projects: mergeTopicProjects(lists, orderedHosts, order), order, nesting };
}

/** Changes where projects stand and show. Null while no machine can save it. */
export function useArrangeTopicProjects() {
  const gt = useGT();
  const arrangement = useTopicProjectArrangement();
  const known = useWritableArrangements();
  const reorder = useOrchestrationCommand(topicProjectCommands.reorder, { reportFailure: false });
  const nest = useOrchestrationCommand(topicProjectCommands.nest, { reportFailure: false });
  if (known.order.size === 0) return null;
  const save = async (change: TopicProjectArrangementChange | null) => {
    if (change === null) return;
    appAtomRegistry.update(movedAtom, (moved) => mergeChanges([moved, change]));
    const writes = arrangementWrites(known, mergeChanges([arrangement, change]));
    const saved = await Promise.all([
      Promise.all(writes.order.map(reorder)),
      Promise.all(writes.nesting.map(nest)),
    ]);
    // One machine is enough: every client reads them all and brings the rest up to date.
    if (
      saved.every(
        (results) => results.length === 0 || results.some(({ _tag }) => _tag === "Success"),
      )
    ) {
      return;
    }
    appAtomRegistry.update(movedAtom, (moved) => ({
      order: withoutTopicProjectPlaces(moved.order, change.order),
      nesting: withoutTopicProjectNesting(moved.nesting, change.nesting),
    }));
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not move the project`,
        description: gt`Check the connection and try again.`,
      }),
    );
  };
  const now = () => Date.now();
  return {
    /** False while every machine only saves the order. */
    canNest: known.nesting.size > 0,
    move: (move: TopicProjectMove) =>
      save(planTopicProjectNest({ ...arrangement, now: now() }, move)),
    takeOut: (slug: string, parent: string) =>
      save({
        order: {},
        nesting: planTopicProjectRemoval({ ...arrangement, now: now() }, slug, parent),
      }),
    showEverything: (slug: string, on: boolean) =>
      save({
        order: {},
        nesting: planTopicProjectEverything({ ...arrangement, now: now() }, slug, on),
      }),
  };
}

/** Enabled machines that are away, and whether what their projects last said is known here. */
export function useOfflineProjectMachines() {
  const lists = useTopicProjects();
  const connected = useConnectedEnvironmentIds();
  const known = new Set(lists.map(({ environmentId }) => environmentId));
  const asked = useServerConfigEnvironmentIds();
  return useEnvironmentIdentities().flatMap(({ environmentId, label }) =>
    // One that answered without projects has none to miss.
    connected.includes(environmentId) || (asked.has(environmentId) && !known.has(environmentId))
      ? []
      : [{ environmentId, label, isKnown: known.has(environmentId) }],
  );
}

/** What the panel in one of a project's main chats covers. */
export function useResponsibilityScope(
  { slug }: Pick<TopicProject, "slug">,
  hostRef: ScopedThreadRef,
): ReadonlyArray<ResponsibilityScope> {
  const arrangement = useTopicProjectArrangement();
  const threadsById = indexTopicProjectThreadsById(useQuietThreadShells());
  return responsibilityScope(arrangement, slug, (project) =>
    project.slug === slug ? hostRef : topicProjectMainChatRef(project, threadsById),
  );
}

/** The projects one shows under. The one the user last came from is first. */
export function useTopicProjectParents(slug: string | null): ReadonlyArray<TopicProject> {
  const arrangement = useTopicProjectArrangement();
  const cameFrom = useAtomValue(cameFromAtom);
  if (slug === null) return [];
  const parents = topicProjectHomes(arrangement, slug).flatMap(({ project, shown }) =>
    shown ? [project] : [],
  );
  return [...parents].sort(
    (left, right) =>
      Number(right.slug === cameFrom.get(slug)) - Number(left.slug === cameFrom.get(slug)),
  );
}

/** For each project opened from the panel of another, which one that was. */
const cameFromAtom = Atom.make<ReadonlyMap<string, string>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web:topic-project-came-from"),
);
export const rememberCameFrom = (slug: string, from: string) =>
  appAtomRegistry.update(cameFromAtom, (map) => new Map(map).set(slug, from));

/** The machines that have projects, the one to make a new one on first. */
export function useTopicProjectHosts(
  excludedEnvironmentIds?: ReadonlySet<EnvironmentId>,
): ReadonlyArray<TopicProjectHost> {
  const environments = useTopicProjects();
  const identities = useEnvironmentIdentities();
  const connected = useConnectedEnvironmentIds();
  const labelById = new Map(
    identities.map((identity) => [identity.environmentId, identity.label] as const),
  );
  return orderTopicProjectHosts(
    environments
      .filter(({ environmentId }) => !excludedEnvironmentIds?.has(environmentId))
      .map(({ environmentId }) => ({
        environmentId,
        label: labelById.get(environmentId) ?? "",
        connected: connected.includes(environmentId),
      })),
    new Map(environments.map(({ environmentId, projects }) => [environmentId, projects])),
  );
}

/** One logical project per slug across connected environments, canonical host first. */
export const useMergedTopicProjects = (
  excludedEnvironmentIds?: ReadonlySet<EnvironmentId>,
): ReadonlyArray<TopicProject> => useTopicProjectArrangement(excludedEnvironmentIds).projects;

/** The project a thread is the main chat of or assigned to. Null for every other thread. */
export function useThreadTopicProject(ref: ScopedThreadRef | null): TopicProjectMembership | null {
  const projects = useMergedTopicProjects();
  if (ref === null) return null;
  return findProjectForThread(projects, ref.environmentId, ref.threadId) ?? null;
}

export function useTopicProjectDetail(environmentId: EnvironmentId, slug: string) {
  return useEnvironmentQuery(topicProjectDetailAtom({ environmentId, input: { slug } }));
}

export function useCanEditTopicProjects(environmentId: EnvironmentId | null): boolean {
  return useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
}

/** The project a thread is explicitly assigned to, if any. */
export function findThreadTopicProjects(
  projects: ReadonlyArray<TopicProjectListItem>,
  threadId: ThreadId,
) {
  return {
    assigned: projects.find((project) => project.threadIds.includes(threadId)) ?? null,
  };
}
