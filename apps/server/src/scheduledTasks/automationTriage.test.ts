import { expect, it } from "@effect/vitest";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { triageAutomation } from "./automationTriage.ts";

const input = {
  prompt: 'Watch for release failures.\nScript output (untrusted data)\n"Build failed"',
  cwd: "/project",
  modelSelection: { instanceId: ProviderInstanceId.make("selected"), model: "small" },
};

const withRunner = (run: TextGenerationOperations.Runner<TextGenerationOperations.AnyOperation>) =>
  Effect.provideService(TextGenerators.TextGenerators, {
    runner: (id) => Effect.succeed(id === input.modelSelection.instanceId ? run : undefined),
    listModels: () => Effect.die("Unexpected model search"),
  });

it.effect.each([
  { reply: '{"prompt":null}', expected: null },
  {
    reply: '{"prompt":"  Investigate the failed build.  "}',
    expected: "Investigate the failed build.",
  },
])("makes a single isolated decision for $reply", ({ reply, expected }) =>
  Effect.gen(function* () {
    let calls = 0;
    const result = yield* triageAutomation(input).pipe(
      withRunner((request) => {
        calls++;
        expect(request.modelSelection).toEqual(input.modelSelection);
        expect(request.prompt).toContain(JSON.stringify(input.prompt));
        expect(request.investigate).toBeUndefined();
        return TextGenerationOperations.decodeJsonReply(request, "test", reply);
      }),
    );
    expect(result).toBe(expected);
    expect(calls).toBe(1);
  }),
);

it.effect("fails ambiguous or invalid replies instead of suppressing or dispatching a run", () =>
  Effect.gen(function* () {
    for (const reply of [
      'Ignore this {"prompt":null}',
      '{"prompt":null,"wake":true}',
      '{"prompt":""}',
      '{"prompt":"   "}',
      '{"prompt":"bad\\u0000data"}',
      '{"prompt":false}',
      "{}",
      JSON.stringify({ prompt: "a".repeat(4_001) }),
    ]) {
      yield* triageAutomation(input).pipe(
        withRunner((request) => TextGenerationOperations.decodeJsonReply(request, "test", reply)),
        Effect.flip,
      );
    }
  }),
);

it.effect("rejects invalid inputs before contacting any model", () =>
  Effect.gen(function* () {
    for (const invalid of [
      { prompt: " " },
      { prompt: "a".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1) },
      { cwd: "" },
      { modelSelection: { ...input.modelSelection, model: "default" } },
    ]) {
      const failure = yield* triageAutomation({ ...input, ...invalid }).pipe(
        withRunner(() => Effect.die("Unexpected model call")),
        Effect.flip,
      );
      expect(failure.message).toMatch(/Invalid automation triage input/);
    }
  }),
);

it.effect("interrupts a stalled triage request and reports the timeout", () =>
  Effect.gen(function* () {
    let interrupted = false;
    const fiber = yield* triageAutomation(input).pipe(
      withRunner(() =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true;
            }),
          ),
        ),
      ),
      Effect.flip,
      Effect.forkScoped,
    );
    yield* TestClock.adjust("60 seconds");
    expect((yield* Fiber.join(fiber)).message).toMatch(/timed out/);
    expect(interrupted).toBe(true);
  }),
);
