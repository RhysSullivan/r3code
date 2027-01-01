import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/**
 * Set up by hand on a machine that may send as the app its phones run. A file, and not the
 * environment, which every agent inherits.
 */
const DirectPushConfig = Schema.Struct({
  /** The bundle id of that app. */
  topic: Schema.NonEmptyString,
  /**
   * The bundle ids of further apps of the same team, the best first. On a phone that has several of
   * them only the first one is alerted, and the app of `topic` only without any of these.
   */
  preferredTopics: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** Prints a provider token of Apple's push service, which lasts an hour. The key stays with it. */
  tokenCommand: Schema.NonEmptyArray(Schema.String),
  /** Stands in for Apple in a rehearsal. */
  origin: Schema.optionalKey(Schema.String),
});
export type DirectPushConfig = typeof DirectPushConfig.Type;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(DirectPushConfig));

/** Reads it each time it is asked, so setting it up needs no restart. None where nothing is set up. */
export const makeConfigReader = Effect.fnUntraced(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "direct-push.json");
  return fs.readFileString(filePath).pipe(
    Effect.map(decode),
    Effect.orElseSucceed(() => Option.none<DirectPushConfig>()),
  );
});
