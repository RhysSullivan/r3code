import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Effect from "effect/Effect";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { captainReminderCheckPrompt, stillOwed } from "./captainReminderCheck.ts";

const check = {
  tasks: [{ title: "Draw it to scale", reports: ["The drawing is done."] }],
  told: ["On it."],
  closing: "The drawing is being checked.",
  goesOn: false,
};
const model = {
  cwd: "/tmp",
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-6" },
};
const answering = (verdict: string) =>
  Effect.provideService(TextGenerators.TextGenerators, {
    runner: () =>
      Effect.succeed((request) =>
        TextGenerationOperations.decodeJsonReply(
          request,
          "test",
          JSON.stringify({ outcome: "The drawing is done", already: "none", verdict }),
        ),
      ),
    listModels: () => Effect.die("Unexpected model search"),
  });

it.effect.each([
  { verdict: "told", goesOn: false, owed: false },
  { verdict: "nothing_new", goesOn: false, owed: false },
  // Which model or machine the workers use is no news, whether or not work goes on for it.
  { verdict: "internal", goesOn: false, owed: false },
  { verdict: "step", goesOn: true, owed: false },
  // Nothing would wake the captain again, so this is the last the user could hear of it.
  { verdict: "step", goesOn: false, owed: true },
  { verdict: "needs_user", goesOn: true, owed: true },
  { verdict: "trouble", goesOn: true, owed: true },
  { verdict: "outcome", goesOn: true, owed: true },
])("owes the user a $verdict that goes on ($goesOn): $owed", ({ verdict, goesOn, owed }) =>
  Effect.gen(function* () {
    expect(yield* stillOwed({ ...check, goesOn }, model).pipe(answering(verdict))).toBe(owed);
  }),
);

it.effect("fails when the model gives no verdict or no model can answer", () =>
  Effect.gen(function* () {
    expect((yield* Effect.exit(stillOwed(check, model).pipe(answering("maybe"))))._tag).toBe(
      "Failure",
    );
    expect((yield* Effect.exit(stillOwed(check, model)))._tag).toBe("Failure");
  }),
);

it.effect("asks Claude when the captain's own model cannot answer without tools", () =>
  Effect.gen(function* () {
    const asked: Array<unknown> = [];
    const provider = (id: string, driver: string, fields: object) => ({
      instanceId: ProviderInstanceId.make(id),
      driverKind: ProviderDriverKind.make(driver),
      enabled: true,
      textGeneration: {},
      snapshot: {
        getSnapshot: Effect.succeed({
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "claude-opus-5-6" }],
          ...fields,
        }),
      },
    });
    const gemini = provider("antigravity", "antigravity", {});
    const claude = {
      ...provider("claudeAgent", "claudeAgent", {}),
      textGeneration: {
        runToolFree: (request: { readonly modelSelection: unknown }) => {
          asked.push(request.modelSelection);
          return Effect.succeed({ outcome: "It is done", already: "none", verdict: "told" });
        },
      },
    };
    const instances = [gemini, claude];
    const owed = stillOwed(check, {
      ...model,
      modelSelection: { instanceId: gemini.instanceId, model: "gemini-4-neon" },
    }).pipe(
      Effect.provideService(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (id: string) =>
          Effect.succeed(instances.find(({ instanceId }) => instanceId === id)),
        listInstances: Effect.succeed(instances),
      } as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]),
    );
    expect(yield* owed).toBe(false);
    expect(asked).toMatchObject([{ instanceId: "claudeAgent", model: "claude-opus-5-6" }]);
  }),
);

it("keeps both ends of a long report", () => {
  const report = `BLUF. ${"detail ".repeat(3_000)} The user has to say yes.`;
  const prompt = captainReminderCheckPrompt({
    ...check,
    tasks: [{ title: "Long", reports: [report] }],
  });
  expect(prompt.length).toBeLessThan(11_000);
  expect(prompt).toContain("BLUF.");
  expect(prompt).toContain("The user has to say yes.");
});
