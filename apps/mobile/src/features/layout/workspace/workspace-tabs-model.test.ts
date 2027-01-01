import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import type { Preferences } from "../../../persistence/mobile-preferences";
import type { HomePage } from "./navigation-tab-order";
import { createWorkspaceTabsModel } from "./workspace-tabs-model";
import { workspaceTabsReducer } from "./workspace-tabs-state";

function open(preferences: Preferences | null, opened: HomePage | null = null) {
  const registry = AtomRegistry.make();
  const preferencesAtom = Atom.make<AsyncResult.AsyncResult<Preferences>>(
    preferences === null ? AsyncResult.initial() : AsyncResult.success(preferences),
  ).pipe(Atom.keepAlive);
  const pageAtom = Atom.make<HomePage>(opened ?? "threads").pipe(Atom.keepAlive);
  const {
    stored,
    opened: openedAtom,
    resolved,
  } = createWorkspaceTabsModel({
    selectedTab: undefined,
    openedPageAtom: opened === null ? null : pageAtom,
    preferencesAtom,
    personal: true,
  });
  return {
    shown: () => registry.get(resolved).selectedTab,
    select: (tab: HomePage) => {
      registry.set(stored, workspaceTabsReducer(registry.get(resolved), { type: "select", tab }));
      registry.set(openedAtom, { pageAtom: null });
    },
    openLink: () => registry.set(openedAtom, { pageAtom }),
    load: (next: Preferences) => registry.set(preferencesAtom, AsyncResult.success(next)),
    movePage: (page: HomePage) => registry.set(pageAtom, page),
  };
}

it("opens on the page it was left on, also when that is known only later", () => {
  const app = open(null);
  app.load({ navigationTab: "notifications" });
  expect(app.shown()).toBe("notifications");
  app.select("groupChats");
  // What was saved does not take the user back.
  app.load({ navigationTab: "notifications" });
  expect(app.shown()).toBe("groupChats");
});

it("puts the page that lists a chat under it when a link opens it", () => {
  const app = open({ navigationTab: "notifications" }, "threads");
  expect(app.shown()).toBe("threads");
  // The projects can load after the chat is on screen, which is then known as one of theirs.
  app.movePage("projects");
  expect(app.shown()).toBe("projects");
  // So does a link that comes while the app is open, until the user goes elsewhere.
  app.movePage("threads");
  app.select("notifications");
  app.openLink();
  expect(app.shown()).toBe("threads");
  app.movePage("projects");
  expect(app.shown()).toBe("projects");
  app.select("groupChats");
  app.movePage("threads");
  expect(app.shown()).toBe("groupChats");
});
