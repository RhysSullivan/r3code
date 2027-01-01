import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { githubReferenceUrl, githubWebUrl } from "@t3tools/client-runtime/change-request-links";
import { useEffect, useRef } from "react";
import type { PullRequestParams } from "../features/pull-requests/usePullRequestDiff";
import { openExternalLink } from "../lib/openExternalUrl";

// Legacy app links still resolve, but never mount a viewer or leave it in Back history.
export function ExternalReferenceScreen({ url }: { readonly url: string | null }) {
  const navigation = useNavigation();
  const handled = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand a mounted legacy route to the OS and remove it from the native stack
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.reset({ index: 0, routes: [{ name: "Home" }] });
    if (url) void openExternalLink(url);
  }, [navigation, url]);
  return null;
}

export function ExternalPullRequestScreen({ route }: StaticScreenProps<PullRequestParams>) {
  const { navigationUrl, initialSummary, host, repository, number } = route.params;
  const url =
    (navigationUrl && githubWebUrl(navigationUrl)) ||
    initialSummary?.url ||
    githubReferenceUrl(host, repository, "pull", number);
  return <ExternalReferenceScreen url={url} />;
}
