// oxlint-disable effecttsgo/node-builtin-import -- a build step script, not app code.
// Runs in Xcode's "Bundle JavaScript" phase, after the bundle: notes in the app what it is made of, so that it takes
// only updates that fit. A Debug build has its JavaScript from the dev server and gets no note, and neither does one
// without a server or a certificate for updates.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { UPDATE_SERVER } from "../src/features/updates/updateServer.ts";
import { builtInId, catalogNames, updateRuntime } from "./update-runtime.ts";

const root = NodePath.resolve(import.meta.dirname, "..");
const { CONFIGURATION, DERIVED_FILE_DIR, TARGET_BUILD_DIR, UNLOCALIZED_RESOURCES_FOLDER_PATH } =
  process.env;

if (!DERIVED_FILE_DIR || !TARGET_BUILD_DIR || UNLOCALIZED_RESOURCES_FOLDER_PATH === undefined) {
  throw new Error("This script requires an Xcode build environment.");
}
const app = NodePath.join(TARGET_BUILD_DIR, UNLOCALIZED_RESOURCES_FOLDER_PATH);
const target = NodePath.join(app, "update-build-info.json");
NodeFS.rmSync(target, { force: true });
const certificateFile = NodePath.join(root, "../mobile/personal-update.crt");
if (CONFIGURATION !== "Debug" && UPDATE_SERVER !== "" && NodeFS.existsSync(certificateFile)) {
  const certificate = NodeFS.readFileSync(certificateFile, "utf8");
  const info = {
    id: builtInId(NodeFS.readFileSync(NodePath.join(app, "main.hbc"))),
    runtimeVersion: updateRuntime(root),
    framework: NodeFS.readFileSync(
      NodePath.join(DERIVED_FILE_DIR, "NitroUIFramework.c.id"),
      "utf8",
    ),
    builtAt: Date.now(),
    url: UPDATE_SERVER,
    certificate: certificate.replace(/-----[A-Z ]+-----|\s/g, ""),
    assets: catalogNames(NodePath.join(DERIVED_FILE_DIR, "NitroUIImages.xcassets")),
  };
  NodeFS.writeFileSync(target, JSON.stringify(info));
}
