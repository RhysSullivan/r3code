// oxlint-disable effecttsgo/node-builtin-import -- runs alone in its helper process, before Effect loads.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";

import { IMAGE_ATTACHMENT_MAX_EDGE } from "@t3tools/shared/image";

// A single-executable server resolves packages on disk only through `require`.
const requireForSharp = NodeModule.createRequire(import.meta.url);

/** Ten times the largest phone photo. A small file can claim any size, and decoding takes memory by it. */
const MAX_PIXELS = 500_000_000;

/** Runs in a process of its own, so that a hostile or huge picture costs no more than itself. */
export async function scaleImage(source: string, target: string) {
  const sharp = requireForSharp("sharp") as (typeof import("sharp"))["default"];
  const pending = `${target}.${process.pid}.part`;
  try {
    await sharp(source, { limitInputPixels: MAX_PIXELS, sequentialRead: true })
      .autoOrient()
      .resize({
        width: IMAGE_ATTACHMENT_MAX_EDGE,
        height: IMAGE_ATTACHMENT_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 85 })
      .toFile(pending);
    await NodeFSP.rename(pending, target);
  } finally {
    await NodeFSP.rm(pending, { force: true });
  }
}
