import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { expandHomePath } from "../os-jank.ts";
import { projectLocationFlags } from "./config.ts";
import {
  launchModelSelection,
  printJson,
  reportThreadErrors,
  ThreadUsageError,
  withThreadTools,
} from "./thread.ts";
import { hasPipedStdin } from "./consoleStdin.ts";

const JsonObject = Schema.Record(Schema.String, Schema.Json);
type JsonObject = typeof JsonObject.Type;
const decodeJsonObject = Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject));
const AskResult = Schema.Struct({ answer: Schema.Json, model: Schema.String });

const TYPES = new Set(["string", "number", "integer", "boolean"]);
const isChoices = (value: Schema.Json): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.length > 0 && value.every(Predicate.isString);

/**
 * `{"act":"boolean","mood":["good","bad"]}` for an object with exactly these fields, or JSON Schema.
 * Undefined for an object that is neither, which would otherwise accept any answer.
 */
const answerSchema = (given: JsonObject): JsonObject | undefined => {
  const fields = Object.entries(given);
  const isShort =
    fields.length > 0 &&
    fields.every(
      ([, value]) => (Predicate.isString(value) && TYPES.has(value)) || isChoices(value),
    );
  // `{"type":"string"}` is JSON Schema, not an object with a text field named "type".
  if (isShort && !(fields.length === 1 && Predicate.isString(given.type))) {
    return {
      type: "object",
      properties: Object.fromEntries(
        fields.map(([name, value]) => [name, isChoices(value) ? { enum: value } : { type: value }]),
      ),
      required: fields.map(([name]) => name),
      additionalProperties: false,
    };
  }
  return ["type", "$ref", "enum", "const", "anyOf", "oneOf", "allOf"].some((key) => key in given)
    ? given
    : undefined;
};

const usage = (detail: string) => new ThreadUsageError({ detail });

const readSchema = Effect.fn("cli.ask.readSchema")(function* (flag: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = flag.startsWith("@")
    ? yield* fs
        .readFileString(yield* expandHomePath(flag.slice(1)))
        .pipe(Effect.mapError(() => usage(`Could not read the schema file ${flag.slice(1)}.`)))
    : flag;
  const given = yield* decodeJsonObject(text).pipe(
    Effect.mapError(() => usage("--schema is not a JSON object.")),
  );
  const schema = answerSchema(given);
  return (
    schema ??
    (yield* usage(
      '--schema takes JSON Schema, or fields with their types: {"act":"boolean","why":"string","mood":["good","bad"]}.',
    ))
  );
});

const readData = Effect.gen(function* () {
  if (!hasPipedStdin()) return undefined;
  const stdio = yield* Stdio.Stdio;
  const read = yield* stdio.stdin.pipe(
    Stream.decodeText,
    Stream.mkString,
    Effect.mapError(() => usage("Could not read stdin.")),
    Effect.timeoutOption("50 seconds"),
  );
  if (Option.isNone(read)) {
    return yield* usage("Nothing finished writing to stdin within 50 seconds.");
  }
  const text = read.value;
  // An upstream command that failed looks like this, and a model would answer about nothing.
  if (text.trim() === "") return yield* usage("The text on stdin is empty, so nothing was asked.");
  return text;
});

const DELIVERY_SCRIPT = `  set -e
  now=$(curl -fsS "https://carrier.example/track/123" | jq -c .events)
  last=$(cat "$T3_STATE/last" 2>/dev/null || printf '[]')
  [ "$now" != "$last" ] || exit 0
  answer=$(jq -cn --argjson before "$last" --argjson after "$now" '{$before,$after}' |
    t3 ask "Does the NEW part need the recipient to do something new?" \\
      --schema '{"act":"boolean","why":"string"}')
  printf '%s' "$answer" | jq -r 'select(.act) | "The delivery needs you: " + .why'
  printf '%s' "$now" > "$T3_STATE/last"`;

export const askCommand = Command.make("ask", {
  ...projectLocationFlags,
  question: Argument.String("question").pipe(Argument.withDescription("The question to answer.")),
  schema: Flag.String("schema").pipe(
    Flag.withDescription(
      'Shape of the answer, printed as JSON: fields with their types such as {"act":"boolean","why":"string"}, JSON Schema, or @file. Without it the answer is text.',
    ),
    Flag.optional,
  ),
  provider: Flag.String("provider").pipe(
    Flag.withDescription("Provider instance id, or a text generator's. Pass with --model."),
    Flag.optional,
  ),
  model: Flag.String("model").pipe(
    Flag.withDescription(
      "Model slug. Defaults to the small model of a provider that needs no tools.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Ask a small model one question about the text on stdin, for scripts. It has no tools and treats the text as untrusted. Exits 1 without an answer, and says why.",
  ),
  Command.withExamples([
    {
      command: DELIVERY_SCRIPT,
      description:
        "A schedule's gateScript that watches a delivery, with promptFromScript on. It runs in sh, so use printf, not echo, for JSON. Ask about the new part only: asked about everything, the model reports old news again. Save what you saw last, after the answer.",
    },
  ]),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const question = flags.question.trim();
      if (question === "") return yield* usage("The question is empty.");
      const schema = Option.isNone(flags.schema)
        ? undefined
        : yield* readSchema(flags.schema.value);
      const modelSelection = yield* launchModelSelection({ ...flags, option: [] });
      const data = yield* readData;
      const { answer } = yield* withThreadTools(
        { ...flags, json: true, clientLabel: "t3 ask" },
        (tools) =>
          tools.call(
            "t3_ask",
            {
              question,
              ...(data === undefined ? {} : { data }),
              ...(schema === undefined ? {} : { schema }),
              ...(modelSelection === undefined ? {} : { modelSelection }),
            },
            AskResult,
          ),
      );
      yield* Predicate.isString(answer) && schema === undefined
        ? Console.log(answer)
        : printJson(answer);
    }).pipe(reportThreadErrors),
  ),
);
