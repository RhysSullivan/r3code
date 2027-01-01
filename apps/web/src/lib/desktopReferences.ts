import { githubWebUrl } from "@t3tools/client-runtime/change-request-links";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { isElectron } from "../env";

// In the personal desktop client these always leave T3, even with the in-app browser selected.
export function desktopReferenceUrl(href: string): string | null {
  if (!isElectron) return null;
  return githubWebUrl(href) ?? (sourceControlClients.parseChangeRequestUrl(href) ? href : null);
}
