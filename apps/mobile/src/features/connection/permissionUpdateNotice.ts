import * as Dialog from "../../components/ui/Dialog";
import {
  installPermissionUpdateNotices,
  parseDismissedPermissionNotices,
  permissionUpdateNoticeCopy,
} from "@t3tools/client-runtime/state/permission-update-notice";
import { sessionHasLegacyPermissions } from "@t3tools/contracts/auth";
import * as Atom from "effect/reactivity/Atom";
import * as SecureStore from "expo-secure-store";
import { getMessages } from "gt-react-native";

import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { appAtomRegistry } from "../../state/atom-registry";
import { projectEnvironmentPresentation } from "../../state/environments";
import { launchFreshAtom } from "../../state/launch-fresh";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";

const storageKey = "t3code.permission-update.v1";

const legacyPermissionEnvironmentsAtom = Atom.make((get) =>
  get(launchFreshAtom)
    ? [...get(environmentPresentations.presentationsAtom).entries()].flatMap(
        ([environmentId, presentation]) => {
          const session = get(environmentSession.sessionStateAtom(environmentId));
          return session._tag === "Success" &&
            !session.waiting &&
            sessionHasLegacyPermissions(session.value)
            ? [projectEnvironmentPresentation(environmentId, presentation)]
            : [];
        },
      )
    : [],
).pipe(Atom.withLabel("mobile:legacy-permission-environments"));

async function loadDismissedEnvironmentIds(): Promise<Set<string>> {
  try {
    await whenProtectedDataAvailable();
    return parseDismissedPermissionNotices(await SecureStore.getItemAsync(storageKey));
  } catch {
    return new Set();
  }
}

export function installPermissionUpdateNotice(): () => void {
  return installPermissionUpdateNotices({
    environments: () => appAtomRegistry.get(legacyPermissionEnvironmentsAtom),
    watch: (listener) =>
      appAtomRegistry.subscribe(legacyPermissionEnvironmentsAtom, listener, { immediate: true }),
    loadDismissed: loadDismissedEnvironmentIds,
    saveDismissed: (ids) => {
      void SecureStore.setItemAsync(storageKey, JSON.stringify(ids)).catch(() => {});
    },
    loadPresenter: async () => {
      const m = await getMessages();
      return (environment, dismiss) => {
        const copy = permissionUpdateNoticeCopy(environment.label, m);
        Dialog.alert(copy.title, copy.message, [{ text: copy.confirm, onPress: dismiss }], {
          cancelable: false,
        });
      };
    },
  });
}
