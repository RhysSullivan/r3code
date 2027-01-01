import { githubReferenceUrl, githubWebUrl } from "@t3tools/client-runtime/change-request-links";
import type { StackNavigationProp } from "nitro-ui-navigation";

import { openUrl } from "../platform/native.ts";
import type { DetailRoutes } from "../routes.ts";

type ForgePage = "PullRequest" | "Issue";

function githubUrlOf(...[name, params]: ForgePageArgs): string | null {
  if (name === "PullRequest") {
    const { initialSummary, host, repository, number } = params;
    return initialSummary?.url ?? githubReferenceUrl(host, repository, "pull", number);
  }
  if (params.tracker !== "github") return null;
  const { url, host, scope, issueKey } = params;
  return (url && githubWebUrl(url)) || githubReferenceUrl(host, scope, "issues", issueKey);
}

type ForgePageArgs = {
  [Name in ForgePage]: [name: Name, params: DetailRoutes[Name]];
}[ForgePage];

/**
 * Opens a pull request or a GitHub issue on GitHub, which this fork uses instead of the app's own
 * pages, as in today's app. False for what only the app can show, such as an issue of Linear.
 */
export function openOnGitHub(...page: ForgePageArgs): boolean {
  const url = githubUrlOf(...page);
  if (url === null) return false;
  openUrl(url);
  return true;
}

export function openForgePage(
  navigation: Pick<StackNavigationProp<DetailRoutes>, "push" | "replace">,
  ...[name, params, how = "push"]: [...ForgePageArgs, how?: "push" | "replace"]
): void {
  if (openOnGitHub(...([name, params] as ForgePageArgs))) return;
  navigation[how](name as ForgePage, params as never);
}
