import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PeerMessages from "./PeerMessages.ts";

/** For a server without links: no thread of a linked environment is in what it tests. */
export const layerWithoutLinks = Layer.succeed(PeerMessages.PeerMessages, {
  send: ({ environmentId }) => Effect.die(`Nothing here is linked to ${environmentId}.`),
});
