import { type AuthSessionState, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Responsibility } from "@t3tools/contracts/responsibility";
import {
  mergeTopicProjectNestings,
  mergeTopicProjectOrders,
  NO_TOPIC_PROJECT_NESTING,
  type TopicProjectNesting,
  type TopicProjectOrder,
} from "@t3tools/contracts/topicProject";
import * as Option from "effect/Option";
import type * as HttpClient from "effect/http/HttpClient";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { withTopicProjectList } from "../topicProjectResponses.ts";
import {
  changedTopicProjects,
  mergeTopicProjects,
  orderTopicProjectHosts,
  projectCoordinatorThreadKeys,
  topicProjectNestingWrites,
  topicProjectOrderWrites,
  type TopicProjectChatMark,
  type TopicProjectHost,
  type TopicProjectLists,
  withoutTopicProjectPlaces,
} from "../topicProjects.ts";
import {
  planTopicProjectEverything,
  planTopicProjectNest,
  planTopicProjectRemoval,
  type TopicProjectArrangement,
  type TopicProjectArrangementChange,
  type TopicProjectMove,
  withoutTopicProjectNesting,
} from "../topicProjectTree.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { EnvironmentConnectionSummary } from "./presentation.ts";
import { type AtomCommand, type AtomCommandResult, runAtomCommand } from "./runtime.ts";
import { sessionHasScope } from "./session.ts";
import { createTopicProjectCommands, createTopicProjectQueries } from "./topicProjectRequests.ts";

/** What comes in this close together is read once. */
const CHANGES_WINDOW_MS = 5_000;

const mergeChanges = (
  changes: ReadonlyArray<{
    readonly order: TopicProjectOrder | undefined;
    readonly nesting: TopicProjectNesting | undefined;
  }>,
): TopicProjectArrangementChange => ({
  order: mergeTopicProjectOrders(changes.map(({ order }) => order)),
  nesting: mergeTopicProjectNestings(changes.map(({ nesting }) => nesting)),
});

const sameHosts = (left: ReadonlyArray<TopicProjectHost>, right: ReadonlyArray<TopicProjectHost>) =>
  left.length === right.length &&
  left.every((host, index) => {
    const other = right[index]!;
    return (
      host.environmentId === other.environmentId &&
      host.label === other.label &&
      host.connected === other.connected
    );
  });

/** The ids of machines, as text. */
type ProjectMachines = string;

/** Every machine's projects as one list, how the user arranged them, and changing both. */
export function createTopicProjectAtoms<R, E>(input: {
  readonly runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentsAtom: Atom.Atom<
    ReadonlyArray<
      Pick<EnvironmentConnectionSummary, "environmentId" | "environmentLabel" | "connectionState">
    >
  >;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  /** Changes each time the user comes back to the app. */
  readonly foregroundReturnsAtom: Atom.Atom<unknown>;
}) {
  const { runtime, registry } = input;
  const topicProjectCommands = createTopicProjectCommands(runtime);
  const { topicProjectChangesAtom, topicProjectWorkDoneAtom, topicProjectResponsibilitiesAtom } =
    createTopicProjectQueries(runtime);

  /** Sends one request to `environmentId`. Failures come back in the result for the caller to show. */
  function runTopicProjectCommand<Input, A, E>(
    command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: Input }, A, E>,
    environmentId: EnvironmentId,
    input: Input,
    signal?: AbortSignal,
  ): Promise<AtomCommandResult<A, E>> {
    return runAtomCommand(
      registry,
      command,
      { environmentId, input },
      { reportFailure: false, reportDefect: false, ...(signal ? { signal } : {}) },
    );
  }

  const listsAtom = Atom.make<TopicProjectLists>(new Map()).pipe(
    Atom.keepAlive,
    Atom.withLabel("topic-project-lists"),
  );

  /** How the user arranged the projects, as each machine last told it. */
  const arrangementsAtom = Atom.make<
    ReadonlyMap<
      EnvironmentId,
      {
        /** Absent when the machine cannot save one. */
        readonly order: TopicProjectOrder | undefined;
        readonly nesting: TopicProjectNesting | undefined;
      }
    >
  >(new Map()).pipe(Atom.keepAlive, Atom.withLabel("topic-project-arrangements"));

  /** Moves made on this device, shown until the machines say the same. */
  const movedAtom = Atom.make<TopicProjectArrangementChange>({
    order: {},
    nesting: NO_TOPIC_PROJECT_NESTING,
  }).pipe(Atom.keepAlive, Atom.withLabel("topic-project-moves"));

  const arrangedAtom = Atom.make((get) =>
    mergeChanges([...get(arrangementsAtom).values(), get(movedAtom)]),
  ).pipe(Atom.withLabel("topic-project-arranged"));

  const hostsAtom = Atom.make((get) =>
    orderTopicProjectHosts(
      get(input.environmentsAtom).map((environment) => ({
        environmentId: environment.environmentId,
        label: environment.environmentLabel,
        connected: environment.connectionState === "connected",
      })),
      get(listsAtom),
    ),
  ).pipe(Atom.withEquality(sameHosts), Atom.withLabel("topic-project-hosts"));

  /** Machines that have answered with projects, the main one first. */
  const topicProjectHostsAtom = Atom.make((get) => {
    const lists = get(listsAtom);
    return get(hostsAtom).filter((host) => lists.has(host.environmentId));
  }).pipe(Atom.withEquality(sameHosts), Atom.withLabel("topic-project-supported-hosts"));

  /** Machines that are away, and whether what their projects last said is known here. */
  const offlineProjectMachinesAtom = Atom.make((get) => {
    const lists = get(listsAtom);
    return get(hostsAtom).flatMap(({ environmentId, label, connected }) => {
      const list = lists.get(environmentId);
      // One without projects has none to miss.
      return connected || list?.length === 0
        ? []
        : [{ environmentId, label, isKnown: list !== undefined }];
    });
  }).pipe(Atom.withLabel("offline-project-machines"));

  const topicProjectsAtom = Atom.make((get) =>
    mergeTopicProjects(get(listsAtom), get(hostsAtom), get(arrangedAtom).order),
  ).pipe(Atom.withLabel("topic-projects"));

  /** Every project with the user's order and what shows under what. */
  const topicProjectArrangementAtom = Atom.make((get): TopicProjectArrangement => ({
    projects: get(topicProjectsAtom),
    ...get(arrangedAtom),
  })).pipe(Atom.withLabel("topic-project-arrangement"));

  /** What each connected machine that takes changes from this device knows of the arrangement. */
  const writableAtom = Atom.make((get) => {
    const order = new Map<EnvironmentId, TopicProjectOrder>();
    const nesting = new Map<EnvironmentId, TopicProjectNesting>();
    for (const { environmentId, connected } of get(hostsAtom)) {
      const known = get(arrangementsAtom).get(environmentId);
      if (
        !connected ||
        known === undefined ||
        !sessionHasScope(get(input.sessionStateAtom(environmentId)), AuthOrchestrationOperateScope)
      ) {
        continue;
      }
      if (known.order !== undefined) order.set(environmentId, known.order);
      if (known.nesting !== undefined) nesting.set(environmentId, known.nesting);
    }
    return { order, nesting };
  }).pipe(Atom.withLabel("topic-project-writable"));

  const canReorderTopicProjectsAtom = Atom.make(
    (get) => get(writableAtom).order.size > 0 && get(topicProjectsAtom).length > 1,
  ).pipe(Atom.withLabel("topic-projects-can-reorder"));

  /** False while every machine only saves the order. */
  const canNestTopicProjectsAtom = Atom.make(
    (get) => get(writableAtom).nesting.size > 0 && get(topicProjectsAtom).length > 1,
  ).pipe(Atom.withLabel("topic-projects-can-nest"));

  /** Tells every connected machine what it is missing. False when a part of it was saved nowhere. */
  async function saveArrangement({ order, nesting }: TopicProjectArrangementChange) {
    const known = registry.get(writableAtom);
    const remember = (
      environmentId: EnvironmentId,
      saved: Partial<TopicProjectArrangementChange>,
    ) =>
      registry.update(arrangementsAtom, (arrangements) =>
        new Map(arrangements).set(environmentId, {
          order: undefined,
          nesting: undefined,
          ...arrangements.get(environmentId),
          ...saved,
        }),
      );
    const [orders, nestings] = await Promise.all([
      Promise.all(
        topicProjectOrderWrites(known.order, order).map(async ({ environmentId, input }) => {
          const result = await runTopicProjectCommand(
            topicProjectCommands.reorder,
            environmentId,
            input,
          );
          if (result._tag === "Success") remember(environmentId, { order: result.value });
          return result._tag === "Success";
        }),
      ),
      Promise.all(
        topicProjectNestingWrites(known.nesting, nesting).map(async ({ environmentId, input }) => {
          const result = await runTopicProjectCommand(
            topicProjectCommands.nest,
            environmentId,
            input,
          );
          if (result._tag === "Success") remember(environmentId, { nesting: result.value });
          return result._tag === "Success";
        }),
      ),
    ]);
    return [orders, nestings].every((saved) => saved.length === 0 || saved.includes(true));
  }

  /** Changes where projects stand and show. False when no machine saved it. */
  async function arrange(change: TopicProjectArrangementChange | null): Promise<boolean> {
    if (change === null) return true;
    const arranged = registry.get(arrangedAtom);
    registry.update(movedAtom, (moved) => mergeChanges([moved, change]));
    // One machine is enough: every client reads them all and brings the rest up to date.
    if (await saveArrangement(mergeChanges([arranged, change]))) return true;
    registry.update(movedAtom, (moved) => ({
      order: withoutTopicProjectPlaces(moved.order, change.order),
      nesting: withoutTopicProjectNesting(moved.nesting, change.nesting),
    }));
    return false;
  }

  const readArrangement = () => ({
    ...registry.get(topicProjectArrangementAtom),
    // oxlint-disable-next-line effecttsgo/global-date -- the moment of a drag, outside any Effect
    now: Date.now(),
  });

  const arrangeTopicProjects = {
    move: (move: TopicProjectMove) => arrange(planTopicProjectNest(readArrangement(), move)),
    takeOut: (slug: string, parent: string) =>
      arrange({ order: {}, nesting: planTopicProjectRemoval(readArrangement(), slug, parent) }),
    showEverything: (slug: string, on: boolean) =>
      arrange({ order: {}, nesting: planTopicProjectEverything(readArrangement(), slug, on) }),
  };

  /** `scopedThreadKey`s of every project's main chats. */
  const projectCoordinatorKeysAtom = Atom.make((get) =>
    projectCoordinatorThreadKeys(get(topicProjectsAtom)),
  ).pipe(
    // Thread lists filter by these, and projects change far more often than their main chats.
    Atom.withEquality(
      (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
        left.size === right.size && [...left].every((key) => right.has(key)),
    ),
    Atom.withLabel("topic-project-coordinator-keys"),
  );

  const restored = new Set<EnvironmentId>();

  /** Brings back what machines last answered, for those that have not answered since the app started. */
  async function restoreTopicProjects(environmentIds: Iterable<EnvironmentId>): Promise<void> {
    await Promise.all(
      [...environmentIds].map(async (environmentId) => {
        if (restored.has(environmentId)) return;
        restored.add(environmentId);
        const result = await runTopicProjectCommand(
          topicProjectCommands.savedList,
          environmentId,
          undefined,
        );
        if (result._tag === "Failure" || Option.isNone(result.value)) return;
        const { projects, order, nesting } = result.value.value;
        // An answer that came in meanwhile is newer.
        if (registry.get(arrangementsAtom).has(environmentId)) return;
        registry.update(listsAtom, (lists) => new Map(lists).set(environmentId, projects));
        registry.update(arrangementsAtom, (arrangements) =>
          new Map(arrangements).set(environmentId, { order, nesting }),
        );
      }),
    );
  }

  /** Reads the projects again. Never rejects; machines that do not answer keep what they had. */
  async function refreshTopicProjects(environmentIds: Iterable<EnvironmentId>): Promise<void> {
    await Promise.all(
      [...new Set(environmentIds)].map(async (environmentId) => {
        const result = await runTopicProjectCommand(
          topicProjectCommands.list,
          environmentId,
          undefined,
        );
        registry.update(listsAtom, (lists) => withTopicProjectList(lists, environmentId, result));
        if (result._tag === "Success") {
          const { order, nesting } = result.value;
          registry.update(arrangementsAtom, (arrangements) =>
            JSON.stringify(arrangements.get(environmentId)) === JSON.stringify({ order, nesting })
              ? arrangements
              : new Map(arrangements).set(environmentId, { order, nesting }),
          );
        }
      }),
    );
    // A machine that was away missed moves, and machines do not tell each other about them.
    await saveArrangement(mergeChanges([...registry.get(arrangementsAtom).values()]));
  }

  /**
   * The ids of some machines as text, so that nothing changes while only their state does. An app
   * reads these where it draws and hands them to the functions below, so that machines that come
   * and go together count as one change, and none while nobody sees the list.
   */
  const machinesAtom = (
    label: string,
    read: (get: Atom.AtomContext) => ReadonlyArray<EnvironmentId>,
  ) =>
    Atom.make((get): ProjectMachines => JSON.stringify(read(get))).pipe(
      Atom.withLabel(`topic-project-machines:${label}`),
    );
  const knownProjectMachinesAtom = machinesAtom("known", (get) =>
    get(input.environmentsAtom)
      .map(({ environmentId }) => environmentId)
      .sort(),
  );
  const connectedProjectMachinesAtom = machinesAtom("connected", (get) =>
    get(input.environmentsAtom)
      .flatMap(({ connectionState, environmentId }) =>
        connectionState === "connected" ? [environmentId] : [],
      )
      .sort(),
  );
  /** Those that have projects, and can say that one changed. */
  const changingProjectMachinesAtom = machinesAtom("changing", (get) =>
    get(topicProjectHostsAtom).flatMap(({ connected, environmentId }) =>
      connected ? [environmentId] : [],
    ),
  );
  const idsOf = (machines: ProjectMachines) => JSON.parse(machines) as ReadonlyArray<EnvironmentId>;

  /** Brings back what the known machines last said, for those that are away. */
  const restoreProjectsOf = (known: ProjectMachines): void =>
    void restoreTopicProjects(idsOf(known));

  /** Reads the projects of these machines now, and on every return to the app until called off. */
  function keepProjectsCurrent(connected: ProjectMachines): () => void {
    const environmentIds = idsOf(connected);
    if (environmentIds.length === 0) return () => undefined;
    const refresh = () => void refreshTopicProjects(environmentIds);
    refresh();
    return registry.subscribe(input.foregroundReturnsAtom, refresh);
  }

  const changed = new Set<EnvironmentId>();
  let changesTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Each change brings all projects of a machine again, and a captain makes several in one turn, so
   * those that come close together share one read.
   */
  function refreshTopicProjectsSoon(environmentIds: Iterable<EnvironmentId>) {
    for (const environmentId of environmentIds) changed.add(environmentId);
    // oxlint-disable-next-line effecttsgo/global-timers -- outlives whoever noticed the change
    changesTimer ??= setTimeout(() => {
      changesTimer = null;
      const due = [...changed];
      changed.clear();
      void refreshTopicProjects(due);
    }, CHANGES_WINDOW_MS);
  }

  /** Reads projects again when one of these machines says that they changed. */
  function followProjectChanges(machines: ProjectMachines): () => void {
    const stops = idsOf(machines).map((environmentId) =>
      registry.subscribe(topicProjectChangesAtom({ environmentId, input: {} }), (change) => {
        if (AsyncResult.isSuccess(change)) refreshTopicProjectsSoon([environmentId]);
      }),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }

  /**
   * The same when a turn of a captain ends, which may have changed them: older machines push thread
   * changes but not project ones.
   */
  function followProjectChats(): () => void {
    let marks: ReadonlyMap<string, TopicProjectChatMark> = new Map();
    const update = () => {
      const next = changedTopicProjects(
        marks,
        registry.get(topicProjectsAtom),
        registry.get(input.threadShellsAtom),
      );
      marks = next.marks;
      if (next.changed.length > 0) {
        refreshTopicProjectsSoon(next.changed.map(({ environmentId }) => environmentId));
      }
    };
    const stops = [
      registry.subscribe(input.threadShellsAtom, update),
      registry.subscribe(topicProjectsAtom, update),
    ];
    update();
    return () => {
      for (const stop of stops) stop();
    };
  }

  /**
   * Reads every entry of a project's list with its words and history, now and whenever the machines'
   * lists change, until it is called off. What it said stays while a later read fails.
   */
  function followProjectResponsibilities(
    environmentId: EnvironmentId,
    slug: string,
    onRead: (entries: ReadonlyArray<Responsibility>) => void,
  ): () => void {
    let latest = 0;
    const read = async () => {
      const attempt = (latest += 1);
      const result = await runTopicProjectCommand(
        topicProjectCommands.responsibilities,
        environmentId,
        { slug },
      );
      if (attempt === latest && result._tag === "Success") onRead(result.value.responsibilities);
    };
    void read();
    const unsubscribe = registry.subscribe(topicProjectsAtom, () => void read());
    return () => {
      latest = -1;
      unsubscribe();
    };
  }

  return {
    followProjectResponsibilities,
    topicProjectCommands,
    runTopicProjectCommand,
    topicProjectChangesAtom,
    topicProjectWorkDoneAtom,
    topicProjectResponsibilitiesAtom,
    topicProjectHostsAtom,
    offlineProjectMachinesAtom,
    topicProjectsAtom,
    topicProjectArrangementAtom,
    canReorderTopicProjectsAtom,
    canNestTopicProjectsAtom,
    arrangeTopicProjects,
    projectCoordinatorKeysAtom,
    refreshTopicProjects,
    knownProjectMachinesAtom,
    connectedProjectMachinesAtom,
    changingProjectMachinesAtom,
    restoreProjectsOf,
    keepProjectsCurrent,
    followProjectChanges,
    followProjectChats,
  };
}
