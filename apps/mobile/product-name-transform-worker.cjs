const path = require("node:path");
const worker = require(
  path.join(path.dirname(require.resolve("uniwind/metro")), "transformer.cjs"),
);
const { jsonWithProductName, keptIn } = require("../../scripts/lib/product-name.ts");

const REPO_ROOT = path.resolve(__dirname, "../..");

/** Metro reads translation catalogs without Babel, so their texts get our name here. */
module.exports = {
  ...worker,
  transform(config, projectRoot, filename, data, options) {
    const file = path.relative(REPO_ROOT, path.resolve(projectRoot, filename));
    const kept = filename.endsWith(".json") ? keptIn(file.replaceAll("\\", "/")) : null;
    const source =
      kept === null ? data : Buffer.from(jsonWithProductName(data.toString("utf8"), kept));
    return worker.transform(config, projectRoot, filename, source, options);
  },
};
