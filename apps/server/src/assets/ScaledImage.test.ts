// oxlint-disable effecttsgo/node-builtin-import -- the fixture needs random pixels, which no codec shrinks.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import sharp from "sharp";

import { removeAttachmentFiles, scaledImageAttachmentId } from "../attachmentStore.ts";
import { scaledImageForChat, withScaledImages } from "./ScaledImage.ts";

const noise = (width: number, height: number, format: "jpeg" | "png") =>
  Effect.promise(() => {
    const pixels = NodeCrypto.randomBytes(width * height * 3);
    const image = sharp(pixels, { raw: { width, height, channels: 3 } });
    return (
      format === "png"
        ? image.png({ compressionLevel: 0 })
        : image.withMetadata({ orientation: 6 }).jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
    ).toBuffer();
  });

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const attachmentsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scaled-image-" });
  const store = Effect.fn(function* (
    type: "image" | "file",
    name: string,
    mimeType: string,
    bytes: Uint8Array,
  ) {
    const extension = path.extname(name).slice(1);
    const id = `thread-${NodeCrypto.randomUUID()}${type === "file" ? `-${extension}` : ""}`;
    const file = path.join(attachmentsDir, `${id}.${extension}`);
    yield* fs.writeFile(file, bytes);
    return {
      file,
      attachment: { type, id, name, mimeType, sizeBytes: bytes.length } satisfies ChatAttachment,
    };
  });
  return { attachmentsDir, fs, path, store };
});

it.layer(NodeServices.layer)("ScaledImage", (it) => {
  it.effect("shows an agent a large picture scaled down and keeps the original's path", () =>
    Effect.gen(function* () {
      const { attachmentsDir, fs, path, store } = yield* setup;
      const bytes = yield* noise(3000, 2200, "jpeg");
      const photo = yield* store("file", "photo.jpg", "image/jpeg", bytes);
      const note = yield* store("file", "note.txt", "text/plain", new Uint8Array(11 << 20));
      const attachments = [photo.attachment, note.attachment];

      const shown = yield* withScaledImages(attachmentsDir, attachments);

      assert.deepStrictEqual([shown[0], shown[2]], attachments);
      const scaled = shown[1]!;
      assert.strictEqual(scaled.type, "image");
      assert.strictEqual(scaled.mimeType, "image/webp");
      const copy = path.join(attachmentsDir, `${scaled.id}.webp`);
      // The phone stores a photo on its side, with a note to turn it.
      const { width, height } = yield* Effect.promise(() => sharp(copy).metadata());
      assert.deepStrictEqual([width, height], [1467, 2000]);
      assert.deepStrictEqual(yield* fs.readFile(photo.file), new Uint8Array(bytes));
      assert.strictEqual(
        (yield* scaledImageForChat({
          attachmentsDir,
          attachmentId: photo.attachment.id,
          source: photo.file,
        }))?.id,
        scaled.id,
      );

      yield* removeAttachmentFiles(fs, photo.file);
      assert.isFalse(yield* fs.exists(copy));
    }).pipe(Effect.scoped),
  );

  it.effect("scales the pictures that no longer fit beside the others", () =>
    Effect.gen(function* () {
      const { attachmentsDir, store } = yield* setup;
      const bytes = yield* noise(2000, 1500, "png");
      const pictures = yield* Effect.forEach([1, 2, 3], (index) =>
        store("image", `${index}.png`, "image/png", bytes),
      );

      const shown = yield* withScaledImages(
        attachmentsDir,
        pictures.map(({ attachment }) => attachment),
      );

      assert.strictEqual(shown.length, 3);
      assert.deepStrictEqual(
        shown.slice(1),
        pictures.slice(1).map(({ attachment }) => attachment),
      );
      assert.strictEqual(shown[0]!.id, scaledImageAttachmentId(pictures[0]!.attachment.id));
      assert.include(shown[0]!.name, pictures[0]!.file);
    }).pipe(Effect.scoped),
  );

  it.effect("passes on a broken picture and shows a long page as it is", () =>
    Effect.gen(function* () {
      const { attachmentsDir, store } = yield* setup;
      const broken = yield* store("file", "broken.png", "image/png", new Uint8Array(11 << 20));
      assert.deepStrictEqual(yield* withScaledImages(attachmentsDir, [broken.attachment]), [
        broken.attachment,
      ]);

      const page = yield* store("file", "page.png", "image/png", yield* noise(500, 8000, "png"));
      assert.isNull(
        yield* scaledImageForChat({
          attachmentsDir,
          attachmentId: page.attachment.id,
          source: page.file,
        }),
      );
    }).pipe(Effect.scoped),
  );
});
