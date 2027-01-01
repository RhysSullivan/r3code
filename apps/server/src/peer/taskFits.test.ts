import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { pathOnlyHere } from "./taskFits.ts";

describe("pathOnlyHere", () => {
  it.effect("names what exists here and cannot be on the other machine", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fits-" });
      const root = path.join(home, "w");
      for (const folder of [
        "w/app/src",
        "w/only/src",
        "w/.rifts/app/fix",
        "w/app/.rifts/fix",
        "notes",
        "my notes",
      ]) {
        yield* fs.makeDirectory(path.join(home, folder), { recursive: true });
      }
      yield* fs.writeFileString(path.join(root, "app/RULES.md"), "");
      yield* fs.symlink(path.join(root, "app/RULES.md"), path.join(root, "RULES.md"));
      const check = (text: string) =>
        pathOnlyHere({ text, home, root, onBoth: [path.join(root, "app")], fs, path });

      for (const text of [
        "Work in ~/w/app/src.",
        `Read ~/w/RULES.md and ${root}/app first`,
        "Compare app/src with and/or w/app, see docs/none",
        "The folder is ~/w, make ~/w/new-one and /var/scratch/t3-fits-made-later/x",
        `Your home is ${home}. Put scratch files into /var/scratch.`,
      ]) {
        expect(yield* check(text)).toBeUndefined();
      }
      expect(yield* check("Review the diff in ~/w/.rifts/app/fix")).toBe("~/w/.rifts/app/fix");
      expect(yield* check("Fix ~/w/app/src, then read ~/notes.")).toBe("~/notes");
      expect(yield* check(`See ${home}/w/only/src`)).toBe(`${home}/w/only/src`);
      // What surrounds a path is not part of it, and the end of a web address or another path is none.
      expect(yield* check("Review app/src using .rifts/app/fix")).toBe(".rifts/app/fix");
      expect(yield* check("Review ~/w/app/.rifts/fix")).toBe("~/w/app/.rifts/fix");
      expect(yield* check("Fix only/src")).toBe("only/src");
      expect(yield* check(`Read "${home}/my notes" first`)).toBe(`${home}/my notes`);
      expect(yield* check(`(${home}/notes/)`)).toBe(`${home}/notes`);
      expect(yield* check(`Read \`${home}/w/only/src:12\`,`)).toBe(`${home}/w/only/src`);
      expect(yield* check(`See https://a.io${home}/notes and a${home}/notes`)).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
