import type { ActivityChange } from "@t3tools/contracts/activityChange";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResponsibilityUserChange } from "@t3tools/contracts/responsibility";
import {
  type TopicProjectCreatePayload,
  type TopicProjectDocKind,
  type TopicProjectDocWriteRequest,
  type TopicProjectInstructionsWriteRequest,
  TopicProjectListResult,
  type TopicProjectMemoryWriteRequest,
  type TopicProjectNesting,
  type TopicProjectOrder,
  type TopicProjectThreadRequest,
  type TopicProjectUpdateRequest,
} from "@t3tools/contracts/topicProject";
import type { WorkDoneSeenRequest } from "@t3tools/contracts/workDone";
import { type WorkDoneList, WorkDonePage } from "@t3tools/contracts/workDoneEntry";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as HttpMethod from "effect/http/HttpMethod";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { makeEnvironmentHttpApiUrlBuilder } from "../rpc/http.ts";
import { subscribeTopicProjectChanges } from "../rpc/client.ts";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import { persistQuery } from "./queryPersistence.ts";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";

const REQUEST_TIMEOUT_MS = 10_000;

type Runtime<R, E> = Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>;
type TopicProjectUrls = ReturnType<typeof makeEnvironmentHttpApiUrlBuilder>["topicProjects"];
type OnProject<Payload> = { readonly slug: string; readonly payload: Payload };

const request = <A, E, R>(
  method: HttpMethod.HttpMethod,
  url: (urls: TopicProjectUrls) => string,
  send: Parameters<
    typeof executeConnectedEnvironmentHttpRequest<"topicProjects", A, E, R>
  >[0]["request"],
) =>
  executeConnectedEnvironmentHttpRequest<"topicProjects", A, E, R>({
    group: "topicProjects",
    method,
    url,
    timeoutMs: REQUEST_TIMEOUT_MS,
    request: send,
  });

const label = (name: string) => `environment-data:topic-projects:${name}`;

// A machine that is away keeps its projects in the list, also after the app starts again.
const savedList = persistQuery(TopicProjectListResult);
const SAVED_LIST_KEY = "topic-projects";

/** Typed requests to a machine's `/api/topic-projects`, with this device's own credentials. */
export function createTopicProjectCommands<R, E>(runtime: Runtime<R, E>) {
  return {
    list: createEnvironmentCommand(runtime, {
      label: label("list"),
      // A refresh started before a change must not put the old list back over the new one.
      concurrency: { mode: "latest", key: ({ environmentId }) => environmentId },
      execute: (_input: undefined, _registry: unknown, environmentId: EnvironmentId) =>
        request(
          "GET",
          (urls) => urls.list(),
          ({ client, headers }) => client.list({ headers }),
        ).pipe(Effect.tap((list) => savedList.save(environmentId, SAVED_LIST_KEY, list))),
    }),
    /** What the machine last answered, from this device's storage. */
    savedList: createEnvironmentCommand(runtime, {
      label: label("saved-list"),
      execute: (_input: undefined, _registry: unknown, environmentId: EnvironmentId) =>
        savedList.load(environmentId, SAVED_LIST_KEY),
    }),
    reorder: createEnvironmentCommand(runtime, {
      label: label("reorder"),
      execute: (payload: TopicProjectOrder) =>
        request(
          "PUT",
          (urls) => urls.reorder(),
          ({ client, headers }) => client.reorder({ headers, payload }),
        ),
    }),
    seeWorkDone: createEnvironmentCommand(runtime, {
      label: label("see-work-done"),
      execute: ({ slug, payload }: OnProject<WorkDoneSeenRequest>) =>
        request(
          "POST",
          (urls) => urls.seeWorkDone({ params: { slug } }),
          ({ client, headers }) => client.seeWorkDone({ headers, params: { slug }, payload }),
        ),
    }),
    changeActivity: createEnvironmentCommand(runtime, {
      label: label("change-activity"),
      execute: ({ slug, payload }: OnProject<ActivityChange>) =>
        request(
          "POST",
          (urls) => urls.changeActivity({ params: { slug } }),
          ({ client, headers }) => client.changeActivity({ headers, params: { slug }, payload }),
        ),
    }),
    nest: createEnvironmentCommand(runtime, {
      label: label("nest"),
      execute: (payload: TopicProjectNesting) =>
        request(
          "PUT",
          (urls) => urls.nest(),
          ({ client, headers }) => client.nest({ headers, payload }),
        ),
    }),
    create: createEnvironmentCommand(runtime, {
      label: label("create"),
      execute: (payload: TopicProjectCreatePayload) =>
        request(
          "POST",
          (urls) => urls.create(),
          ({ client, headers }) => client.create({ headers, payload }),
        ),
    }),
    get: createEnvironmentCommand(runtime, {
      label: label("get"),
      execute: (params: { readonly slug: string }) =>
        request(
          "GET",
          (urls) => urls.get({ params }),
          ({ client, headers }) => client.get({ headers, params }),
        ),
    }),
    update: createEnvironmentCommand(runtime, {
      label: label("update"),
      execute: ({ slug, payload }: OnProject<TopicProjectUpdateRequest>) =>
        request(
          "PATCH",
          (urls) => urls.update({ params: { slug } }),
          ({ client, headers }) => client.update({ headers, params: { slug }, payload }),
        ),
    }),
    remove: createEnvironmentCommand(runtime, {
      label: label("remove"),
      execute: (params: { readonly slug: string }) =>
        request(
          "DELETE",
          (urls) => urls.remove({ params }),
          ({ client, headers }) => client.remove({ headers, params }),
        ),
    }),
    writeInstructions: createEnvironmentCommand(runtime, {
      label: label("write-instructions"),
      execute: ({ slug, payload }: OnProject<TopicProjectInstructionsWriteRequest>) =>
        request(
          "PUT",
          (urls) => urls.writeInstructions({ params: { slug } }),
          ({ client, headers }) => client.writeInstructions({ headers, params: { slug }, payload }),
        ),
    }),
    writeMemory: createEnvironmentCommand(runtime, {
      label: label("write-memory"),
      execute: ({ slug, payload }: OnProject<TopicProjectMemoryWriteRequest>) =>
        request(
          "PUT",
          (urls) => urls.writeMemory({ params: { slug } }),
          ({ client, headers }) => client.writeMemory({ headers, params: { slug }, payload }),
        ),
    }),
    readDoc: createEnvironmentCommand(runtime, {
      label: label("read-doc"),
      execute: (params: {
        readonly slug: string;
        readonly kind: TopicProjectDocKind;
        readonly fileName: string;
      }) =>
        request(
          "GET",
          (urls) => urls.readDoc({ params }),
          ({ client, headers }) => client.readDoc({ headers, params }),
        ),
    }),
    writeDoc: createEnvironmentCommand(runtime, {
      label: label("write-doc"),
      execute: ({ slug, payload }: OnProject<TopicProjectDocWriteRequest>) =>
        request(
          "POST",
          (urls) => urls.writeDoc({ params: { slug } }),
          ({ client, headers }) => client.writeDoc({ headers, params: { slug }, payload }),
        ),
    }),
    removeDoc: createEnvironmentCommand(runtime, {
      label: label("remove-doc"),
      execute: (params: { readonly slug: string; readonly fileName: string }) =>
        request(
          "DELETE",
          (urls) => urls.removeDoc({ params }),
          ({ client, headers }) => client.removeDoc({ headers, params }),
        ),
    }),
    responsibilities: createEnvironmentCommand(runtime, {
      label: label("responsibilities"),
      execute: (params: { readonly slug: string }) =>
        request(
          "GET",
          (urls) => urls.responsibilities({ params }),
          ({ client, headers }) => client.responsibilities({ headers, params }),
        ),
    }),
    changeResponsibility: createEnvironmentCommand(runtime, {
      label: label("change-responsibility"),
      execute: ({ slug, payload }: OnProject<ResponsibilityUserChange>) =>
        request(
          "POST",
          (urls) => urls.changeResponsibility({ params: { slug } }),
          ({ client, headers }) =>
            client.changeResponsibility({ headers, params: { slug }, payload }),
        ),
    }),
    setThread: createEnvironmentCommand(runtime, {
      label: label("set-thread"),
      execute: ({ slug, payload }: OnProject<TopicProjectThreadRequest>) =>
        request(
          "POST",
          (urls) => urls.setThread({ params: { slug } }),
          ({ client, headers }) => client.setThread({ headers, params: { slug }, payload }),
        ),
    }),
  };
}

/** What the machines tell of their projects, read again whenever they say that it changed. */
export function createTopicProjectQueries<R, E>(runtime: Runtime<R, E>) {
  /** What each machine says about changed projects. Silent on machines that cannot tell. */
  const topicProjectChangesAtom = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: label("changes"),
    subscribe: (input: Record<string, never>) => subscribeTopicProjectChanges(input),
  });

  /** Moves on each time a machine says that one project's lists changed. */
  const projectRevisionAtom = Atom.family((key: string) => {
    const [environmentId, slug] = key.split("\n") as [EnvironmentId, string];
    let revision = 0;
    return Atom.make((get) => {
      const change = get(topicProjectChangesAtom({ environmentId, input: {} }));
      if (AsyncResult.isSuccess(change) && change.value.slug === slug) {
        revision = change.value.revision;
      }
      return revision;
    }).pipe(Atom.withLabel(`topic-project-revision:${key}`));
  });

  /** One page of what a project finished. A machine that is away keeps what it last told. */
  const topicProjectWorkDoneAtom = createEnvironmentQueryAtomFamily(runtime, {
    label: label("work-done"),
    execute: ({
      slug,
      ...query
    }: {
      readonly slug: string;
      readonly before?: string;
      readonly list?: WorkDoneList;
    }) => {
      const input = { params: { slug }, query };
      return request(
        "GET",
        (urls) => urls.workDone(input),
        ({ client, headers }) => client.workDone({ headers, ...input }),
      );
    },
    persistence: persistQuery(WorkDonePage, { isForAway: true }),
    refreshIntervalMs: 60_000,
    refreshTrigger: ({ environmentId, input }) =>
      projectRevisionAtom(`${environmentId}\n${input.slug}`),
  });

  /** The whole list of a project, for reading several at once. */
  const topicProjectResponsibilitiesAtom = createEnvironmentQueryAtomFamily(runtime, {
    label: label("responsibilities-read"),
    execute: (params: { readonly slug: string }) =>
      request(
        "GET",
        (urls) => urls.responsibilities({ params }),
        ({ client, headers }) => client.responsibilities({ headers, params }),
      ),
    refreshIntervalMs: 60_000,
    refreshTrigger: ({ environmentId, input }) =>
      projectRevisionAtom(`${environmentId}\n${input.slug}`),
  });

  return { topicProjectChangesAtom, topicProjectWorkDoneAtom, topicProjectResponsibilitiesAtom };
}
