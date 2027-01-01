import { msg } from "gt-i18n";
import type { M } from "gt-i18n";

interface LegacyPermissionEnvironment {
  readonly environmentId: string;
  readonly label: string;
}

/** Shows one notice; `dismiss` is called once the user has acknowledged it. */
export type PermissionUpdatePresenter<E> = (environment: E, dismiss: () => void) => void;

export function permissionUpdateNoticeCopy(label: string, resolve: M) {
  return {
    title: resolve(msg`Permissions have changed for ${{ environment: label }}`),
    message: resolve(
      msg(
        "This connection still uses the old permissions, so some actions may no longer be available. Pair again using a new link with the permissions you need.",
      ),
    ),
    confirm: resolve(msg("Got it")),
  };
}

/**
 * Tells the user, once per environment, that a paired session still carries
 * the legacy permission set. App-lifetime; presents one notice at a time.
 */
export function installPermissionUpdateNotices<E extends LegacyPermissionEnvironment>(input: {
  readonly environments: () => ReadonlyArray<E>;
  /** Calls `listener` now and whenever `environments` changes. */
  readonly watch: (listener: () => void) => () => void;
  readonly loadDismissed: () => Promise<Set<string>>;
  readonly saveDismissed: (environmentIds: ReadonlyArray<string>) => void;
  /** Resolved before each notice, so it can wait for the app's messages. */
  readonly loadPresenter: () => Promise<PermissionUpdatePresenter<E>>;
}): () => void {
  let dismissed: Set<string> | null = null;
  const shownThisLaunch = new Set<string>();
  let showing = false;
  let disposed = false;

  const presentNext = async () => {
    if (disposed || dismissed === null || showing) return;
    const present = await input.loadPresenter();
    if (disposed || showing) return;
    const known = dismissed;
    const environment = input
      .environments()
      .find(
        ({ environmentId }) => !known.has(environmentId) && !shownThisLaunch.has(environmentId),
      );
    if (!environment) return;
    showing = true;
    shownThisLaunch.add(environment.environmentId);
    present(environment, () => {
      known.add(environment.environmentId);
      showing = false;
      input.saveDismissed([...known]);
      void presentNext();
    });
  };

  const unsubscribe = input.watch(() => void presentNext());
  void input.loadDismissed().then((ids) => {
    dismissed = ids;
    void presentNext();
  });
  return () => {
    disposed = true;
    unsubscribe();
  };
}

/** The stored list of dismissed environments; anything unreadable counts as none. */
export function parseDismissedPermissionNotices(raw: string | null | undefined): Set<string> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}
