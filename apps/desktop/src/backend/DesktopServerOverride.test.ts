import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import { resolveServerEnvironment, serverOverridePath } from "./DesktopServerOverride.ts";

const ELECTRON = "44.13.3";

/** Reading the file takes real time, so the test's clock may only move on between two reads. */
const passTime = (seconds: number) =>
  Effect.forEach(
    Array.from({ length: seconds / 10 }),
    () =>
      TestClock.withLive(Effect.sleep("5 millis")).pipe(
        Effect.andThen(TestClock.adjust("10 seconds")),
      ),
    { discard: true },
  );

const withApp = <A, E>(
  run: (input: {
    readonly environment: DesktopEnvironment.DesktopEnvironment["Service"];
    readonly newer: string;
    readonly write: (override: object | string) => Effect.Effect<void>;
    readonly entry: Effect.Effect<string>;
  }) => Effect.Effect<A, E, FileSystem.FileSystem>,
  platform: NodeJS.Platform = "darwin",
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-server-override-" });
    const newer = path.join(baseDir, "deploys/2.0.0/T3 Code.app/Contents/Resources");
    const served = path.join(newer, "app.asar/apps/server/dist");
    yield* fs.makeDirectory(served, { recursive: true });
    yield* fs.writeFileString(path.join(served, "bin.mjs"), "");
    return yield* Effect.gen(function* () {
      const environment = yield* DesktopEnvironment.DesktopEnvironment;
      const file = serverOverridePath(environment);
      return yield* run({
        environment,
        newer,
        write: (override) =>
          fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(
              Effect.andThen(
                fs.writeFileString(
                  file,
                  typeof override === "string" ? override : JSON.stringify(override),
                ),
              ),
              Effect.orDie,
            ),
        entry: resolveServerEnvironment(ELECTRON).pipe(
          Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.map((resolved) => resolved?.backendEntryPath ?? "none"),
        ),
      });
    }).pipe(
      Effect.provide(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: baseDir,
          platform,
          processArch: "arm64",
          appVersion: "1.0.0",
          appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
          isPackaged: true,
          resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              DesktopConfig.layerTest({ T3CODE_HOME: baseDir }),
              DesktopManagedPolicy.layerTest(),
            ),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("DesktopServerOverride", () => {
  it.effect("runs the server of the app beside it, and says which app it is", () =>
    withApp(({ environment, newer, write, entry }) =>
      Effect.gen(function* () {
        assert.equal(yield* entry, environment.backendEntryPath);
        yield* write({ appVersion: "1.0.0", electron: ELECTRON, resources: newer });
        assert.equal(yield* entry, `${newer}/app.asar/apps/server/dist/bin.mjs`);
        const fs = yield* FileSystem.FileSystem;
        const shell = yield* fs.readFileString(`${environment.baseDir}/runtime/desktop-shell.json`);
        assert.include(JSON.parse(shell), { appVersion: "1.0.0", electron: ELECTRON });
      }),
    ),
  );

  it.effect("runs its own server if the newer one was made for another app or is gone", () =>
    withApp(({ environment, newer, write, entry }) =>
      Effect.gen(function* () {
        for (const override of [
          { appVersion: "0.9.0", electron: ELECTRON, resources: newer },
          { appVersion: "1.0.0", electron: "43.0.0", resources: newer },
          { appVersion: "1.0.0", electron: ELECTRON, resources: `${newer}-gone` },
          { appVersion: "1.0.0", electron: ELECTRON },
          "{ cut off",
        ]) {
          yield* write(override);
          assert.equal(yield* entry, environment.backendEntryPath);
        }
      }),
    ),
  );

  it.effect("starts no server while a deploy copies the data", () =>
    withApp(({ newer, write, entry }) =>
      Effect.gen(function* () {
        const held = { appVersion: "1.0.0", electron: ELECTRON, holdUntil: 60_000 };
        yield* write(held);
        const launch = yield* Effect.forkChild(entry);
        yield* passTime(20);
        assert.isUndefined(launch.pollUnsafe());
        yield* write({ ...held, holdUntil: undefined, resources: newer });
        yield* passTime(10);
        assert.equal(yield* Fiber.join(launch), `${newer}/app.asar/apps/server/dist/bin.mjs`);
      }),
    ),
  );

  it.effect("starts none, and waits for nothing, while the app itself is replaced", () =>
    withApp(({ environment, write, entry }) =>
      Effect.gen(function* () {
        const held = { appVersion: "1.0.0", electron: ELECTRON };
        yield* write({ ...held, holdUntil: 30_000 });
        const launch = yield* Effect.forkChild(entry);
        yield* passTime(10);
        yield* write({ ...held, closingUntil: 40_000 });
        yield* passTime(10);
        assert.equal(yield* Fiber.join(launch), "none");
        yield* passTime(30);
        assert.equal(yield* entry, environment.backendEntryPath);
      }),
    ),
  );

  it.effect("starts by itself once a deploy that held it is dead", () =>
    withApp(({ environment, write, entry }) =>
      Effect.gen(function* () {
        const held = { appVersion: "1.0.0", electron: ELECTRON };
        yield* write({ ...held, holdUntil: 30_000 });
        const launch = yield* Effect.forkChild(entry);
        yield* passTime(20);
        yield* write({ ...held, holdUntil: 50_000 });
        yield* passTime(20);
        assert.isUndefined(launch.pollUnsafe());
        yield* passTime(20);
        assert.equal(yield* Fiber.join(launch), environment.backendEntryPath);
        yield* write({ ...held, holdUntil: 9e15 });
        assert.equal(yield* entry, environment.backendEntryPath);
      }),
    ),
  );

  it.effect("leaves other systems alone", () =>
    withApp(
      ({ environment, newer, write, entry }) =>
        Effect.gen(function* () {
          yield* write({ appVersion: "1.0.0", electron: ELECTRON, resources: newer });
          assert.equal(yield* entry, environment.backendEntryPath);
        }),
      "linux",
    ),
  );
});
