import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as TopicProjectNesting from "../../../topicProjects/topicProjectNesting.ts";

/** Slugs of projects that work of the project `slug` may also show in, without its own. */
export const requireLinkable = Effect.fn("ResponsibilityToolkit.requireLinkable")(function* (
  slug: string,
  alsoIn: ReadonlyArray<string> | undefined,
) {
  if (alsoIn === undefined) return undefined;
  const others = [...new Set(alsoIn)].filter((other) => other !== slug);
  const { known } =
    others.length === 0
      ? { known: new Set<string>() }
      : yield* TopicProjectNesting.readGraph.pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
  const unknown = others.filter((other) => !known.has(other));
  if (unknown.length === 0) return others;
  return yield* new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `Nothing was changed: there is no project ${unknown.join(", ")}. \`t3_claude_project_list\` has every slug.`,
  });
});
