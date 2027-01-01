// The server runs from source in development, so our name goes in while Node loads each file. See
// docs/internals/19_product-name.md.
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import { productNamePlugin } from "../../../scripts/lib/product-name-build.ts";

const { transform } = productNamePlugin();

NodeModule.registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.startsWith("file:") || url.includes("/node_modules/") || loaded.source == null)
      return loaded;
    const source =
      typeof loaded.source === "string" ? loaded.source : new TextDecoder().decode(loaded.source);
    const renamed = transform(source, NodeURL.fileURLToPath(url));
    return renamed === null ? loaded : { ...loaded, source: renamed.code };
  },
});
