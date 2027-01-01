// oxlint-disable effecttsgo/node-builtin-import -- lease wrappers do not require FileSystem/Path services
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

const EXCLUSIVE = Number.MAX_SAFE_INTEGER;

// Resolve symlinks on the nearest existing ancestor so symlinked parents and
// removed-then-recreated checkouts share one semaphore key across callers.
const canonicalizeLeaseKey = async (cwd: string) => {
  let candidate = cwd;
  const missingSuffix: Array<string> = [];
  let links = 0;
  while (true) {
    try {
      const ancestor = await NodeFSP.realpath(candidate);
      // After missing/.. the next component may be a symlink. Resolve it before any later "..".
      const up = missingSuffix.indexOf("..");
      const rest = up < 0 ? [] : missingSuffix.splice(up + 1);
      const resolved = NodePath.resolve(ancestor, ...missingSuffix);
      if (rest.length === 0) return resolved;
      candidate = [resolved, ...rest].join(NodePath.sep);
      missingSuffix.length = 0;
      continue;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        break;
      }
    }
    const linkPath = candidate.replace(NodePath.sep === "/" ? /\/+$/ : /[/\\]+$/, "");
    const parent = NodePath.dirname(linkPath);
    if (!linkPath || parent === linkPath) break;
    const target = await NodeFSP.readlink(linkPath).catch(() => undefined);
    if (target !== undefined) {
      if (++links > 40) break;
      // Let the filesystem follow symlinks before interpreting any ".." components.
      candidate = NodePath.isAbsolute(target) ? target : `${parent}${NodePath.sep}${target}`;
    } else {
      missingSuffix.unshift(NodePath.basename(linkPath));
      candidate = parent;
    }
  }
  return NodePath.resolve(cwd);
};

// Share only in-flight lookups so a later turn cannot race a checkout to the
// same semaphore, and a subsequent operation can still observe a changed link.
const pendingKeys = new Map<string, Promise<string>>();
const leaseKey = (cwd: string) =>
  Effect.promise(() => {
    const pending = pendingKeys.get(cwd);
    if (pending) return pending;
    const key = canonicalizeLeaseKey(cwd).finally(() => pendingKeys.delete(cwd));
    pendingKeys.set(cwd, key);
    return key;
  });

/** One key for every spelling of a workspace path, whether or not the folder exists. */
export const workspaceKey = (cwd: string) =>
  Effect.zipWith(HostProcess.isWindows, leaseKey(cwd), (isWindows, key) =>
    isWindows ? key.toLowerCase() : key,
  );

const withCanonicalKey = <A, E, R>(
  cwd: string,
  run: (key: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => Effect.flatMap(workspaceKey(cwd), run);

const makeKeyedLease = () => {
  const leases = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();
  return <A, E, R>(
    cwd: string,
    permits: number,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      const lease = leases.get(cwd) ?? { semaphore: Semaphore.makeUnsafe(EXCLUSIVE), users: 0 };
      leases.set(cwd, lease);
      lease.users++;
      return lease.semaphore
        .withPermits(permits)(effect)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              lease.users--;
              if (lease.users === 0) leases.delete(cwd);
            }),
          ),
        );
    });
};

/**
 * A folder's turn starts and Git changes. Holders of one kind share the folder, holders of
 * different kinds wait for each other, and `alone` shares it with nobody.
 */
type FolderUse = "turn-start" | "local" | "alone";
interface FolderWaiter {
  readonly use: FolderUse;
  readonly admitted: Deferred.Deferred<void>;
}

interface FolderInUse {
  use: FolderUse;
  holders: number;
  readonly waiting: Array<FolderWaiter>;
}

const makeFolderUses = () => {
  const folders = new Map<string, FolderInUse>();
  // Counts all of them before it wakes the first: a woken fiber runs at once, and can leave the
  // folder again before the next one is woken.
  const admit = (folder: FolderInUse, waiters: ReadonlyArray<FolderWaiter>) => {
    for (const waiter of waiters) {
      folder.waiting.splice(folder.waiting.indexOf(waiter), 1);
      folder.holders++;
    }
    for (const waiter of waiters) Deferred.doneUnsafe(waiter.admitted, Effect.void);
  };
  const release = (cwd: string) => {
    const folder = folders.get(cwd);
    if (folder === undefined || --folder.holders > 0) return;
    const next = folder.waiting[0];
    if (next === undefined) {
      folders.delete(cwd);
      return;
    }
    folder.use = next.use;
    admit(
      folder,
      next.use === "alone" ? [next] : folder.waiting.filter((waiter) => waiter.use === next.use),
    );
  };
  const leave = (cwd: string, folder: FolderInUse, waiter: FolderWaiter) => {
    const index = folder.waiting.indexOf(waiter);
    // Admitted in the moment it was interrupted: nobody else would let the folder go.
    if (index < 0) return release(cwd);
    folder.waiting.splice(index, 1);
    if (folder.use !== "turn-start") return;
    // Starts that waited only behind this one join those that run.
    const other = folder.waiting.findIndex((queued) => queued.use !== "turn-start");
    admit(folder, folder.waiting.slice(0, other < 0 ? undefined : other));
  };
  /** Enters now, or gives the place to wait in. */
  const enter = (cwd: string, use: FolderUse) => {
    const folder = folders.get(cwd);
    if (folder === undefined) {
      folders.set(cwd, { use, holders: 1, waiting: [] });
      return undefined;
    }
    // `local` work holds the folder while it waits for the checkout lease, which other `local`
    // work can own: it joins past any waiter, or the two would wait for each other. A turn start
    // waits behind other work, or a busy project would never let a branch switch in.
    if (
      folder.use === use &&
      (use === "local" || (use === "turn-start" && folder.waiting.length === 0))
    ) {
      folder.holders++;
      return undefined;
    }
    const waiter: FolderWaiter = { use, admitted: Deferred.makeUnsafe<void>() };
    folder.waiting.push(waiter);
    return { folder, waiter };
  };
  // Only the wait and the work can be interrupted. An interruption between entering and the
  // finalizer would leave the folder held for good.
  return <A, E, R>(
    cwd: string,
    use: FolderUse,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        const place = enter(cwd, use);
        const work = restore(effect).pipe(Effect.ensuring(Effect.sync(() => release(cwd))));
        if (place === undefined) return work;
        return restore(Deferred.await(place.waiter.admitted)).pipe(
          Effect.onInterrupt(() => Effect.sync(() => leave(cwd, place.folder, place.waiter))),
          Effect.andThen(work),
        );
      }),
    );
};

const workspaceLease = makeKeyedLease();
const checkoutLease = makeKeyedLease();
const terminalLease = makeKeyedLease();
const folderUse = makeFolderUses();

/** Exclusive over the folder: for work that removes, recreates or rewrites it. */
export const withWorkspaceLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => withCanonicalKey(cwd, (key) => workspaceLease(key, EXCLUSIVE, effect));

/** Waits out exclusive holders of the folder; shared holders never wait on each other. */
const withSharedWorkspaceLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => workspaceLease(cwd, 1, effect);

/**
 * For threads that work in a project's own checkouts. Their starts never recreate one, so they do
 * not wait for each other: in a busy project the exclusive lease made every message wait for all
 * the starts before it.
 */
export const withSharedTurnStartLeases = <A, E, R>(
  roots: ReadonlyArray<string>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  // Aliases can name the same non-reentrant lease, and projects can list checkouts in opposite orders.
  Effect.forEach(roots, (root) => withCanonicalKey(root, Effect.succeed), {
    concurrency: 8,
  }).pipe(
    Effect.flatMap((keys) =>
      [...new Set(keys)]
        .sort()
        .reduceRight(
          (next, key) => withSharedWorkspaceLease(key, folderUse(key, "turn-start", next)),
          effect,
        ),
    ),
  );

// Turn startup can recreate the checkout. Keep it apart from terminal startup
// and local Git changes, but let it overlap publishing an already prepared branch.
export const withTurnStartLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  withCanonicalKey(cwd, (key) => withSharedWorkspaceLease(key, folderUse(key, "alone", effect)));

export type WithLocalChanges = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

// Keep the branch stable and the directory alive through push and PR creation.
export const withGitActionLease = <A, E, R>(
  cwd: string,
  run: (local: WithLocalChanges) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  withCanonicalKey(cwd, (key) =>
    withSharedWorkspaceLease(
      key,
      checkoutLease(
        key,
        EXCLUSIVE,
        run((effect) => folderUse(key, "local", effect)),
      ),
    ),
  );

// A branch switch may already have passed its idle check. Reserve it before
// waiting for a push, so a later turn cannot start on the outgoing branch.
export const withGitCheckoutLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  withCanonicalKey(cwd, (key) =>
    withSharedWorkspaceLease(key, folderUse(key, "local", checkoutLease(key, EXCLUSIVE, effect))),
  );

// Terminal startup can recreate a removed worktree, so opens on one path exclude
// each other; they hold the folder shared so they do not wait for Git work.
export const withTerminalLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  withCanonicalKey(cwd, (key) =>
    terminalLease(key, EXCLUSIVE, withSharedWorkspaceLease(key, folderUse(key, "local", effect))),
  );
