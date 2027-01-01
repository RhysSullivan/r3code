/**
 * Tabs for a step only the user may do, in a browser that no agent can see into. No browser offers
 * that to this app yet, so there are none: this keeps the place for one.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import { ServerBrowserTabNotFoundError, type ServerBrowserViewer } from "./ServerBrowser.ts";

interface TabKey {
  readonly threadId: string;
  readonly tabId: string;
}

export class UserHeldTabs extends Context.Service<
  UserHeldTabs,
  {
    readonly has: (key: TabKey) => boolean;
    readonly attachViewer: (
      input: TabKey & { readonly canOperate: boolean; readonly paused?: boolean },
    ) => Effect.Effect<ServerBrowserViewer, ServerBrowserTabNotFoundError, Scope.Scope>;
  }
>()("t3/preview/UserHeldTabs") {}

export const layer = Layer.succeed(UserHeldTabs, {
  has: () => false,
  attachViewer: Effect.fn("UserHeldTabs.attachViewer")(function* ({ threadId, tabId }) {
    return yield* new ServerBrowserTabNotFoundError({ threadId, tabId });
  }),
});
