import {
  installPermissionUpdateNotices,
  parseDismissedPermissionNotices,
  permissionUpdateNoticeCopy,
} from "@t3tools/client-runtime/state/permission-update-notice";
import { sessionHasLegacyPermissions } from "@t3tools/contracts/auth";
import * as Atom from "effect/reactivity/Atom";

import { m } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { showAlert } from "../../ui/uikit.ts";

const storageKey = "t3code.permission-update.v1";

const legacyPermissionEnvironmentsAtom = Atom.make((get) =>
  [...get(environmentPresentations.presentationsAtom).entries()].flatMap(
    ([environmentId, presentation]) => {
      const session = get(environmentSession.sessionStateAtom(environmentId));
      return session._tag === "Success" &&
        !session.waiting &&
        sessionHasLegacyPermissions(session.value)
        ? [{ environmentId, label: presentation.entry.target.label }]
        : [];
    },
  ),
).pipe(Atom.withLabel("nitro:legacy-permission-environments"));

/** apps/mobile's permission update notice, as a native alert. */
export function installPermissionUpdateNotice(): () => void {
  return installPermissionUpdateNotices({
    environments: () => appAtomRegistry.get(legacyPermissionEnvironmentsAtom),
    watch: (listener) =>
      appAtomRegistry.subscribe(legacyPermissionEnvironmentsAtom, listener, { immediate: true }),
    loadDismissed: async () => {
      try {
        return parseDismissedPermissionNotices(t3Platform().getSecureItem(storageKey));
      } catch {
        return new Set();
      }
    },
    saveDismissed: (ids) => {
      // A failed write only means the notice shows again at the next launch.
      try {
        void Promise.resolve(t3Platform().setSecureItem(storageKey, JSON.stringify(ids))).catch(
          () => {},
        );
      } catch {}
    },
    loadPresenter: async () => (environment, dismiss) => {
      const copy = permissionUpdateNoticeCopy(environment.label, m);
      void showAlert(copy.title, copy.message, [{ title: copy.confirm }]).then(dismiss);
    },
  });
}
