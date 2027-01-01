import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";

/**
 * Lets an update on a Mac replace the server and leave the window open. The script that installs it puts a
 * whole newer app beside this one, holds the server back while it copies the data, and names that app here. This app's
 * own program then runs the server that is in there, so macOS sees no other program.
 */
const { logInfo, logWarning } = makeComponentLogger("desktop-server-override");

const Override = Schema.Struct({
  /** Only the app it was tried with uses it. Once that app is replaced, the new one runs its own server. */
  appVersion: Schema.String,
  electron: Schema.String,
  /** The Resources folder of the app whose server runs. Without one, this app runs its own. */
  resources: Schema.optional(Schema.String),
  /** Unix milliseconds. No server may start until then, because the data is being copied. A deploy that is
   * at work keeps moving it on. */
  holdUntil: Schema.optional(Schema.Number),
  /** The same while the app itself is replaced. It is about to quit, and must not wait for this first. */
  closingUntil: Schema.optional(Schema.Number),
});
const decodeOverride = Schema.decodeUnknownEffect(Schema.fromJsonString(Override));

/** What a deploy needs to know about the app that is open. */
const Shell = Schema.Struct({
  appVersion: Schema.String,
  electron: Schema.String,
  pid: Schema.Number,
});
const encodeShell = Schema.encodeEffect(Schema.fromJsonString(Shell));

// The deploy writes half a minute. More than this is a mistake, which must not keep T3 closed.
const LONGEST_HOLD = Duration.toMillis(Duration.minutes(2));
const POLL = Duration.millis(100);

export const serverOverridePath = (
  environment: Pick<DesktopEnvironment.DesktopEnvironment["Service"], "path" | "baseDir">,
) => environment.path.join(environment.baseDir, "runtime", "desktop-server.json");

/** Tells a deploy that this app can do it, and with which Electron its server has to run. */
const describeShell = Effect.fn("desktop.serverOverride.describeShell")(function* (
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
  electron: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = environment.path.join(environment.baseDir, "runtime", "desktop-shell.json");
  yield* fs.makeDirectory(environment.path.dirname(file), { recursive: true });
  yield* fs.writeFileString(
    file,
    yield* encodeShell({ appVersion: environment.appVersion, electron, pid: process.pid }),
  );
});

/**
 * The environment whose server this launch runs: the app's own, or that of the app beside it. Null while the
 * app is being replaced.
 */
export const resolveServerEnvironment = Effect.fn("desktop.serverOverride.resolve")(function* (
  electron = process.versions.electron,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (!environment.isPackaged || environment.platform !== "darwin" || electron === undefined)
    return environment;
  const fs = yield* FileSystem.FileSystem;
  const { path } = environment;
  yield* describeShell(environment, electron).pipe(
    Effect.catch((cause) => logWarning("could not describe the app", { cause })),
  );
  const read = fs
    .readFileString(serverOverridePath(environment))
    .pipe(
      Effect.flatMap(decodeOverride),
      Effect.option,
      Effect.map(
        Option.filter(
          (override) =>
            override.appVersion === environment.appVersion && override.electron === electron,
        ),
      ),
    );
  let override = yield* read;
  const lasts = (until: number | undefined, now: number) =>
    until !== undefined && until > now && until - now <= LONGEST_HOLD;
  while (Option.isSome(override)) {
    const now = yield* Clock.currentTimeMillis;
    if (lasts(override.value.closingUntil, now)) return null;
    if (!lasts(override.value.holdUntil, now)) break;
    yield* Effect.sleep(POLL);
    override = yield* read;
  }
  const resources = Option.getOrUndefined(override)?.resources;
  if (resources === undefined) return environment;
  const serverRoot = path.join(resources, "app.asar");
  const backendEntryPath = path.join(serverRoot, "apps/server/dist/bin.mjs");
  // Electron finds files inside the archive, but not the archive itself.
  if (!(yield* fs.exists(backendEntryPath).pipe(Effect.orElseSucceed(() => false)))) {
    yield* logWarning("the newer server is gone; this app runs its own", { resources });
    return environment;
  }
  yield* logInfo("running the newer server beside this app", { resources });
  return {
    ...environment,
    resourcesPath: resources,
    serverRoot,
    backendEntryPath,
  } satisfies DesktopEnvironment.DesktopEnvironment["Service"];
});
