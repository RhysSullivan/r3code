const path = require("node:path");
const { keptIn, withProductName } = require("./product-name.ts");

const REPO_ROOT = path.resolve(__dirname, "../..");

/** The phone's part of product-name.ts. It runs last, after GT hashed each English text. */
module.exports = function productName() {
  return {
    name: "t3code-product-name",
    post(file) {
      if (!file.code.includes("T3")) return;
      const kept = keptIn(path.relative(REPO_ROOT, file.opts.filename ?? "").replaceAll("\\", "/"));
      if (kept === null) return;
      const renameValue = ({ node }) => {
        const value = withProductName(node.value, kept);
        if (value === node.value) return;
        node.value = value;
        node.extra = undefined;
      };
      file.path.traverse({
        StringLiteral: renameValue,
        JSXText: renameValue,
        TemplateElement({ node }) {
          node.value = {
            raw: withProductName(node.value.raw, kept),
            cooked:
              node.value.cooked == null
                ? node.value.cooked
                : withProductName(node.value.cooked, kept),
          };
        },
      });
    },
  };
};
