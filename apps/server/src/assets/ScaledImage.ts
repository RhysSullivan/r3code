// oxlint-disable effecttsgo/node-builtin-import -- the isolated decoder process is an external runtime boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { IMAGE_ATTACHMENT_MAX_EDGE, imageMimeType } from "@t3tools/shared/image";
import type { ImageDimensions } from "@t3tools/shared/imageDimensions";
import { resizeSnapShotSource } from "@t3tools/shared/snapShotSource";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { resolveAttachmentPath, scaledImageAttachmentId } from "../attachmentStore.ts";
import { readImageDimensionsFromHeader } from "./MediaFile.ts";

const SCALED_MIME_TYPE = "image/webp";
const SCALE_TIMEOUT_MS = 45_000;
/** How long an agent waits for all pictures of a message. It gets the others by path only. */
const TURN_TIMEOUT_MS = 60_000;
const RETRY_FAILED_AFTER_MS = 10 * 60_000;
/** Base64 adds a third, and Anthropic takes requests of up to 32 MB. */
const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024;

class ScaledImageError extends Schema.TaggedError<ScaledImageError>()("ScaledImageError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to scale an attached picture.";
  }
}

// One at a time: decoding a very large picture can take more than a gigabyte.
const lock = Semaphore.makeUnsafe(1);
const failedUntil = new Map<string, number>();

/** The picture's copy that fits a model and a chat, made on first use. Null where it can't be made. */
const ensureScaledImage = Effect.fn("ScaledImage.ensure")(function* (input: {
  readonly attachmentsDir: string;
  readonly attachmentId: string;
  readonly source: string;
}) {
  const id = scaledImageAttachmentId(input.attachmentId);
  const path =
    id === null
      ? null
      : resolveAttachmentRelativePath({
          attachmentsDir: input.attachmentsDir,
          relativePath: `${id}.webp`,
        });
  if (id === null || path === null) return null;
  const fs = yield* FileSystem.FileSystem;
  const clock = yield* Clock.Clock;
  const executable = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;
  const environment = yield* HostProcess.Environment;
  const isMade = fs.exists(path).pipe(Effect.orElseSucceed(() => false));
  // Pictures that are waiting to be scaled hold up nobody whose copy is there.
  if (yield* isMade) return { id, path };
  const scale = Effect.gen(function* () {
    if (yield* isMade) return { id, path };
    if ((failedUntil.get(path) ?? 0) > clock.currentTimeMillisUnsafe()) return null;
    // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
    const entry = NodeURL.fileURLToPath(
      new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
    );
    yield* Effect.tryPromise({
      try: (signal) =>
        new Promise<void>((resolve, reject) => {
          NodeChildProcess.execFile(
            executable,
            [...(isExecutable ? [] : [entry]), "__scale-image", input.source, path],
            {
              signal,
              timeout: SCALE_TIMEOUT_MS,
              windowsHide: true,
              env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
            },
            (error) => (error ? reject(error) : resolve()),
          );
        }),
      catch: (cause) => new ScaledImageError({ cause }),
    });
    return { id, path };
  }).pipe(
    Effect.catch((error) => {
      if (failedUntil.size >= 1024) failedUntil.delete(failedUntil.keys().next().value!);
      failedUntil.set(path, clock.currentTimeMillisUnsafe() + RETRY_FAILED_AFTER_MS);
      return Effect.logWarning("Could not scale an attached picture.", { error }).pipe(
        Effect.as(null),
      );
    }),
  );
  return yield* lock.withPermits(1)(scale);
});

/** The copy a chat shows. A long page would be unreadable in it, so that one is shown as it is. */
export const scaledImageForChat = Effect.fn("ScaledImage.forChat")(function* (input: {
  readonly attachmentsDir: string;
  readonly attachmentId: string;
  readonly source: string;
}) {
  if (imageMimeType({ name: input.source, mimeType: "" }) === null) return null;
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(input.source).pipe(Effect.orElseSucceed(() => null));
  if (info === null || Number(info.size) <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return null;
  const scaled = yield* ensureScaledImage(input);
  if (scaled === null) return null;
  const dimensions = yield* readImageDimensionsFromHeader(scaled.path);
  return dimensions !== null &&
    Math.min(dimensions.width, dimensions.height) < IMAGE_ATTACHMENT_MAX_EDGE / 4
    ? null
    : { ...scaled, dimensions };
});

const size = ({ width, height }: ImageDimensions) => `${width} × ${height}`;

const scaledAttachment = Effect.fn("ScaledImage.attachment")(function* (
  attachmentsDir: string,
  attachment: ChatAttachment,
) {
  const source = resolveAttachmentPath({ attachmentsDir, attachment });
  if (source === null) return null;
  const scaled = yield* ensureScaledImage({ attachmentsDir, attachmentId: attachment.id, source });
  if (scaled === null) return null;
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(scaled.path).pipe(Effect.orElseSucceed(() => null));
  if (info === null) return null;
  const [from, to] = yield* Effect.all([
    readImageDimensionsFromHeader(source),
    readImageDimensionsFromHeader(scaled.path),
  ]);
  const sizes = from && to ? ` from ${size(from)} to ${size(to)}` : "";
  return {
    type: "image",
    id: scaled.id,
    name: `${attachment.name}, scaled down${sizes}`,
    mimeType: SCALED_MIME_TYPE,
    sizeBytes: Number(info.size),
    // Where things are in a captured window goes by the picture's size.
    ...("source" in attachment && attachment.source && "capturedAt" in attachment.source
      ? { source: resizeSnapShotSource(attachment.source, to ?? undefined) }
      : {}),
  } satisfies ChatAttachment;
});

/**
 * What an agent gets to see: a picture too large for a model keeps its path and is shown scaled
 * down, and so are the pictures that no longer fit beside the others.
 */
export const withScaledImages = Effect.fn("ScaledImage.withScaledImages")(function* (
  attachmentsDir: string,
  attachments: ReadonlyArray<ChatAttachment>,
) {
  const clock = yield* Clock.Clock;
  const deadline = clock.currentTimeMillisUnsafe() + TURN_TIMEOUT_MS;
  const copies = new Map<ChatAttachment, ChatAttachment>();
  const scale = Effect.fnUntraced(function* (attachment: ChatAttachment) {
    const copy = yield* scaledAttachment(attachmentsDir, attachment).pipe(
      Effect.timeoutOption(Math.max(0, deadline - clock.currentTimeMillisUnsafe())),
      Effect.map(Option.getOrNull),
    );
    // A small picture with many pixels can come out larger than it was.
    if (copy === null || (attachment.type === "image" && copy.sizeBytes >= attachment.sizeBytes))
      return 0;
    copies.set(attachment, copy);
    return copy.sizeBytes;
  });

  let inlineBytes = 0;
  const pictures: Array<ChatAttachment> = [];
  for (const attachment of attachments) {
    if (attachment.type === "image") {
      pictures.push(attachment);
      inlineBytes += attachment.sizeBytes;
    } else if (
      attachment.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES &&
      imageMimeType(attachment) !== null
    ) {
      inlineBytes += yield* scale(attachment);
    }
  }
  // The largest go first, so that as many as possible stay as they are.
  for (const picture of pictures.toSorted((left, right) => right.sizeBytes - left.sizeBytes)) {
    if (inlineBytes <= MAX_INLINE_IMAGE_BYTES) break;
    const bytes = yield* scale(picture);
    if (bytes > 0) inlineBytes += bytes - picture.sizeBytes;
  }

  return attachments.flatMap((attachment): ReadonlyArray<ChatAttachment> => {
    const copy = copies.get(attachment);
    if (copy === undefined) return [attachment];
    if (attachment.type === "file") return [attachment, copy];
    const original = resolveAttachmentPath({ attachmentsDir, attachment });
    return [{ ...copy, name: `${copy.name}, full size at ${original}` }];
  });
});
