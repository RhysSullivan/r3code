import { squashAtomCommandFailure, type AtomCommandResult } from "./state/runtime.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  TopicProjectConflictError,
  TopicProjectExistsError,
  TopicProjectInvalidError,
  TopicProjectNotFoundError,
  TopicProjectResponsibilityNotFoundError,
  TopicProjectTooLargeError,
  type TopicProjectListResult,
} from "@t3tools/contracts/topicProject";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";

import { errorDisplayMessage } from "./errors/index.ts";
import type { TopicProjectLists } from "./topicProjects.ts";

const isTopicProjectError = Schema.is(
  Schema.Union([
    TopicProjectConflictError,
    TopicProjectExistsError,
    TopicProjectInvalidError,
    TopicProjectNotFoundError,
    TopicProjectResponsibilityNotFoundError,
    TopicProjectTooLargeError,
  ]),
);

export type TopicProjectFailure = Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>;

/** The project error behind a failed request, which the shared HTTP client wraps as its cause. */
export function topicProjectError(failure: Pick<TopicProjectFailure, "cause">) {
  const error = squashAtomCommandFailure(failure);
  if (isTopicProjectError(error)) return error;
  const cause = error instanceof Error ? error.cause : undefined;
  return isTopicProjectError(cause) ? cause : null;
}

/** Whether the machine answered but runs a version without projects. */
function lacksTopicProjects(failure: Pick<TopicProjectFailure, "cause">): boolean {
  const error = squashAtomCommandFailure(failure) as {
    readonly _tag?: unknown;
    readonly status?: unknown;
  } | null;
  return (
    (error?._tag === "RemoteEnvironmentAuthUndeclaredStatusError" && error.status === 404) ||
    // Some older servers answer unknown paths with the web app's page.
    error?._tag === "RemoteEnvironmentAuthInvalidJsonError"
  );
}

/**
 * The cached lists after one machine answered. A machine without the feature leaves the cache, and
 * any other failure, such as being offline, keeps what was last seen.
 */
export function withTopicProjectList(
  lists: TopicProjectLists,
  environmentId: EnvironmentId,
  result: AtomCommandResult<TopicProjectListResult, unknown>,
): TopicProjectLists {
  if (result._tag === "Success") {
    const previous = lists.get(environmentId);
    // Rows read these lists, so an unchanged answer must not render them again.
    if (previous && JSON.stringify(previous) === JSON.stringify(result.value.projects)) {
      return lists;
    }
    return new Map(lists).set(environmentId, result.value.projects);
  }
  if (!lists.has(environmentId) || !lacksTopicProjects(result)) return lists;
  const next = new Map(lists);
  next.delete(environmentId);
  return next;
}

export function topicProjectErrorMessage(failure: TopicProjectFailure, m: M): string {
  const error = topicProjectError(failure);
  switch (error?._tag) {
    case "TopicProjectConflictError":
      return m(msg("This file changed since you opened it."));
    case "TopicProjectExistsError":
      return m(msg("A project with this name already exists."));
    case "TopicProjectInvalidError":
      return m(msg("That file name cannot be used."));
    case "TopicProjectNotFoundError":
      return m(msg("This no longer exists. It may have been moved or deleted."));
    case "TopicProjectResponsibilityNotFoundError":
      return m(msg("This item is no longer in the list."));
    case "TopicProjectTooLargeError":
      return m(
        error.limit === "doc_bytes"
          ? msg("A document can be at most 30 MB.")
          : msg("This project has no room left for that document."),
      );
    case undefined:
      return (
        errorDisplayMessage(squashAtomCommandFailure(failure), m) ??
        m(msg("Check the connection and try again."))
      );
  }
}
