import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import {
  CLOSED_PROJECT_LIST,
  isProjectListBeside,
  isSameThread,
  projectListOf,
  type ProjectListPreference,
} from "./projectList.ts";
import { createProjectList } from "./state/projectList.ts";

const chat = (threadId: string, environmentId = "server") => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});

it("keeps the list a chat was opened from beside it, else shows a main chat its own", () => {
  const [host, led] = [chat("main"), chat("led")];
  const ledThere = { isOpen: true, host, thread: led };
  expect(projectListOf(ledThere, chat("led"), false)).toEqual(host);
  // Also where the list led to another project's main chat.
  expect(projectListOf(ledThere, chat("led"), true)).toEqual(host);
  expect(projectListOf(ledThere, chat("other"), true)).toEqual(chat("other"));
  expect(projectListOf(ledThere, chat("other"), false)).toBeNull();
  expect(projectListOf(CLOSED_PROJECT_LIST, null, false)).toBeNull();
  expect(isSameThread(led, chat("led", "laptop"))).toBe(false);
  expect(isProjectListBeside(ledThere, host)).toBe(true);
  expect(isProjectListBeside(ledThere, led)).toBe(true);
  // Another project's chat starts with its conversation, however the user got there.
  expect(isProjectListBeside(ledThere, chat("other"))).toBe(false);
  expect(isProjectListBeside({ ...ledThere, isOpen: false }, host)).toBe(false);
});

it("saves only what changed, and closes the list once the user picks a chat", () => {
  const registry = AtomRegistry.make();
  const saved = Atom.make<ProjectListPreference>(CLOSED_PROJECT_LIST).pipe(Atom.keepAlive);
  let saves = 0;
  const list = createProjectList({
    registry,
    preferenceAtom: saved,
    save: (preference) => {
      saves += 1;
      registry.set(saved, preference);
    },
  });
  expect(list.isProjectListOpen()).toBe(false);
  list.startWithConversation();
  expect(saves).toBe(0);
  list.openProjectList(chat("main"), chat("main"));
  expect(registry.get(list.projectListAtom).thread).toBeUndefined();
  list.changeProjectList({ host: chat("main"), thread: chat("led") });
  expect(registry.get(list.projectListAtom)).toEqual({
    isOpen: true,
    host: chat("main"),
    thread: chat("led"),
  });
  list.startWithConversation();
  expect(registry.get(list.projectListAtom).thread).toBeUndefined();
  expect(list.isProjectListOpen()).toBe(false);
});
