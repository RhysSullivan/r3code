import { useAtomValue } from "@effect/atom-react";
import { CLOSED_PROJECT_LIST } from "@t3tools/client-runtime/project-list";
import { createProjectList } from "@t3tools/client-runtime/state/project-list";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";

export {
  isProjectListBeside,
  isSameThread,
  projectListOf,
} from "@t3tools/client-runtime/project-list";

const projectList = createProjectList({
  registry: appAtomRegistry,
  preferenceAtom: Atom.make(
    (get) =>
      AsyncResult.getOrElse(get(mobilePreferencesAtom), () => ({
        projectList: CLOSED_PROJECT_LIST,
      })).projectList ?? CLOSED_PROJECT_LIST,
  ),
  save: (preference) =>
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, { projectList: preference }),
});

export const {
  changeProjectList,
  isProjectListOpen,
  openProjectList,
  projectListItemsAtom,
  projectListOffsets,
  startWithConversation,
} = projectList;

export const useProjectList = () => useAtomValue(projectList.projectListAtom);
