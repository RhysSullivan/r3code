import { describe, expect, it } from "vite-plus/test";

import {
  installPermissionUpdateNotices,
  parseDismissedPermissionNotices,
} from "./permissionUpdateNotice.ts";

const environments = [
  { environmentId: "a", label: "A" },
  { environmentId: "b", label: "B" },
  { environmentId: "c", label: "C" },
];

describe("installPermissionUpdateNotices", () => {
  it("shows one notice at a time, skips dismissed ones and saves each dismissal", async () => {
    const saved: Array<ReadonlyArray<string>> = [];
    let next = Promise.withResolvers<{ id: string; dismiss: () => void }>();
    const stop = installPermissionUpdateNotices({
      environments: () => environments,
      watch: () => () => {},
      loadDismissed: async () => new Set(["b"]),
      saveDismissed: (ids) => saved.push(ids),
      loadPresenter: async () => (environment, dismiss) =>
        next.resolve({ id: environment.environmentId, dismiss }),
    });
    const first = await next.promise;
    expect(first.id).toBe("a");

    next = Promise.withResolvers();
    first.dismiss();
    expect((await next.promise).id).toBe("c");
    expect(saved).toEqual([["b", "a"]]);
    stop();
  });

  it("treats a damaged stored list as empty", () => {
    expect(parseDismissedPermissionNotices("{")).toEqual(new Set());
    expect(parseDismissedPermissionNotices('["a",1]')).toEqual(new Set(["a"]));
    expect(parseDismissedPermissionNotices(null)).toEqual(new Set());
  });
});
