import { isPresentedRoute } from "./routePresentations.ts";

/**
 * The deep link of the thread a tab's stack shows, on its chat or a page such as its files. A sheet
 * or modal counts as the page under it: a thread's sheet can also open over the thread list.
 */
export function threadDeepLinkOnScreen(
  routes: ReadonlyArray<{ readonly name: string; readonly params?: object | undefined }>,
): string | undefined {
  const page = routes.findLast((route) => !isPresentedRoute(route.name));
  const { environmentId, threadId } = (page?.params ?? {}) as Readonly<Record<string, unknown>>;
  return typeof environmentId === "string" && typeof threadId === "string"
    ? `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`
    : undefined;
}
