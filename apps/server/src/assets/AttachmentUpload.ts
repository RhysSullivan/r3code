// oxlint-disable effecttsgo/node-builtin-import -- exclusive copy and streaming hashes are filesystem boundaries missing from Effect's API.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import {
  ATTACHMENT_UPLOAD_URL_TTL_MS,
  AttachmentStorageFullError,
  AttachmentStorageUnavailableError,
  AttachmentUploadSigningKeyError,
  type AttachmentCreateUploadUrlInput,
} from "@t3tools/contracts/assets";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { isSvgAttachment } from "@t3tools/shared/image";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import {
  attachmentFileExtension,
  createPendingAttachmentId,
  createResumableAttachmentId,
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  resolveAttachmentPathById,
  sweepStalePendingAttachments,
} from "../attachmentStore.ts";
import {
  attachmentStoragePaths,
  largeAttachmentPiecesDir,
  largeAttachmentsDir,
  resolveAttachmentRelativePath,
} from "../attachmentPaths.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../auth/utils.ts";
import * as AssetSigner from "./AssetSigner.ts";
import * as ServerConfig from "../config.ts";
import { fileSystemBlockSize } from "../fileSystemBlockSize.ts";
import { inferImageExtension } from "../imageMime.ts";
import * as DocumentText from "../provider/DocumentText.ts";

export const ATTACHMENT_UPLOAD_ROUTE_PREFIX = "/api/attachments/upload";

const PENDING_ATTACHMENT_SWEEP_INTERVAL_MS = 15 * 60_000;
const lastPendingSweepByDirectory = new Map<string, number>();

const AttachmentUploadClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("attachment-upload"),
  type: Schema.Literals(["image", "file"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("image" as const)),
  ),
  attachmentId: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  expiresAt: Schema.Number,
  resumable: Schema.optionalKey(Schema.Literal(true)),
});
export type AttachmentUploadClaims = typeof AttachmentUploadClaims.Type;

const attachmentUploadClaimsJson = Schema.fromJsonString(AttachmentUploadClaims);
const decodeAttachmentUploadClaims = Schema.decodeUnknownOption(attachmentUploadClaimsJson);
const encodeAttachmentUploadClaims = Schema.encodeSync(attachmentUploadClaimsJson);

function decodeClaims(encodedPayload: string): AttachmentUploadClaims | null {
  try {
    return Option.getOrNull(decodeAttachmentUploadClaims(base64UrlDecodeUtf8(encodedPayload)));
  } catch {
    return null;
  }
}

const isStorageFull = Schema.is(AttachmentStorageFullError);
const isLargeUpload = (sizeBytes: number) => sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES;

/** Where an upload is published, and the folder its pieces wait in on the same drive. */
function uploadFolders(attachmentsDir: string, sizeBytes: number) {
  return isLargeUpload(sizeBytes)
    ? {
        final: largeAttachmentsDir(attachmentsDir),
        pieces: largeAttachmentPiecesDir(attachmentsDir),
      }
    : { final: attachmentsDir, pieces: attachmentsDir };
}

/** Makes the folders. A link to a drive that is not there fails here instead of filling another. */
const makeUploadFolders = Effect.fn("AttachmentUpload.makeUploadFolders")(function* (
  folders: ReturnType<typeof uploadFolders>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(folders.pieces, { recursive: true });
});

const storedSize = Effect.fn("AttachmentUpload.storedSize")(function* (path: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.stat(path).pipe(
    Effect.map((info) => Number(info.size)),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
  );
});

function resumablePaths(
  attachmentsDir: string,
  upload: { readonly attachmentId: string; readonly extension: string; readonly sizeBytes: number },
) {
  const folders = uploadFolders(attachmentsDir, upload.sizeBytes);
  const relativePath = `${upload.attachmentId}${upload.extension}`;
  const finalPath = resolveAttachmentRelativePath({ attachmentsDir: folders.final, relativePath });
  const partPath = resolveAttachmentRelativePath({
    attachmentsDir: folders.pieces,
    relativePath: `${relativePath}.part`,
  });
  return finalPath && partPath ? { folders, finalPath, partPath } : null;
}

interface UploadWriter {
  readonly lock: Semaphore.Semaphore;
  users: number;
  stop: Deferred.Deferred<void> | undefined;
}

/** By the path of the pieces. */
const uploadWriters = new Map<string, UploadWriter>();

/**
 * Runs `use` as the only one that touches an upload. Whoever comes last wins: a client that lost
 * its connection is back before the server notices, and must not wait for its own dead request.
 * Gives `None` when somebody newer took over.
 */
const asOnlyWriter = <A, E, R>(partPath: string, use: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const writer: UploadWriter = uploadWriters.get(partPath) ?? {
      lock: Semaphore.makeUnsafe(1),
      users: 0,
      stop: undefined,
    };
    uploadWriters.set(partPath, writer);
    if (writer.stop) Deferred.doneUnsafe(writer.stop, Effect.void);
    const stop = (writer.stop = Deferred.makeUnsafe<void>());
    writer.users += 1;
    return Effect.raceFirst(
      writer.lock.withPermits(1)(use).pipe(Effect.asSome),
      Deferred.await(stop).pipe(Effect.as(Option.none<A>())),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          writer.users -= 1;
          if (writer.users === 0) uploadWriters.delete(partPath);
        }),
      ),
    );
  });

/** What arrived so far would keep its room from everybody for a day. */
const dropPieces = Effect.fn("AttachmentUpload.dropPieces")(function* (
  paths: NonNullable<ReturnType<typeof resumablePaths>>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.remove(paths.partPath, { force: true }).pipe(Effect.ignore);
});

/** Publishes an upload that arrived in full. The caller is its only writer. */
const publishResumableUpload = Effect.fn("AttachmentUpload.publishResumable")(function* (
  paths: NonNullable<ReturnType<typeof resumablePaths>>,
  sizeBytes: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const stored = yield* storedSize(paths.partPath);
  if (stored !== sizeBytes) return yield* new UploadRefused(staleOffset(stored ?? 0));
  const documents = yield* DocumentText.DocumentText;
  yield* Effect.uninterruptible(fileSystem.rename(paths.partPath, paths.finalPath));
  yield* documents.ensure(paths.finalPath);
});

export const issueAttachmentUploadUrl = Effect.fn("AttachmentUpload.issueUrl")(function* (
  input: AttachmentCreateUploadUrlInput,
) {
  const issued = yield* issueUploadUrl(input, null);
  return {
    attachmentId: issued.attachmentId,
    relativeUrl: issued.relativeUrl,
    expiresAt: issued.expiresAt,
  };
});

/**
 * As above for a client's own upload. With a `resumeKey` the same file of the same session gets the
 * same upload again, and hears how much of it is stored.
 */
export const issueClientAttachmentUploadUrl = Effect.fn("AttachmentUpload.issueClientUrl")(
  function* (input: AttachmentCreateUploadUrlInput, sessionId: string) {
    if (input.type !== "file" || input.resumeKey === undefined) {
      return yield* issueAttachmentUploadUrl(input);
    }
    const config = yield* ServerConfig.ServerConfig;
    const issued = yield* issueUploadUrl(input, [
      sessionId,
      input.resumeKey,
      input.name,
      input.mimeType,
      input.sizeBytes,
    ]);
    const paths = resumablePaths(config.attachmentsDir, {
      attachmentId: issued.attachmentId,
      extension: issued.extension,
      sizeBytes: input.sizeBytes,
    });
    const unavailable = (cause: unknown) => new AttachmentStorageUnavailableError({ cause });
    if (!paths) return yield* unavailable(new Error("Invalid attachment path."));
    const { pieces } = paths.folders;
    const stored = yield* asOnlyWriter(
      paths.partPath,
      Effect.gen(function* () {
        yield* makeUploadFolders(paths.folders);
        const finished = yield* storedSize(paths.finalPath);
        if (finished !== null) return finished;
        const received = (yield* storedSize(paths.partPath)) ?? 0;
        // The server stopped between the last byte and publishing.
        if (received === input.sizeBytes) yield* publishResumableUpload(paths, received);
        else if (isLargeUpload(input.sizeBytes)) {
          const neededBytes = input.sizeBytes - received;
          const room = yield* claimRoom(pieces, issued.attachmentId, neededBytes);
          if (!room.ok) {
            if (room.isTooFull) yield* dropPieces(paths);
            return yield* new AttachmentStorageFullError({
              neededBytes,
              availableBytes: room.availableBytes,
            });
          }
        }
        return received;
      }),
    ).pipe(Effect.mapError((cause) => (isStorageFull(cause) ? cause : unavailable(cause))));
    if (Option.isNone(stored)) {
      return yield* unavailable(new Error("A newer request took over this upload."));
    }
    const receivedBytes = stored.value;
    return {
      attachmentId: issued.attachmentId,
      relativeUrl: issued.relativeUrl,
      expiresAt: issued.expiresAt,
      receivedBytes,
    };
  },
);

const issueUploadUrl = Effect.fnUntraced(function* (
  input: AttachmentCreateUploadUrlInput,
  resumeParts: ReadonlyArray<string | number> | null,
) {
  const config = yield* ServerConfig.ServerConfig;
  const nowMs = yield* Clock.currentTimeMillis;
  const previousSweep = lastPendingSweepByDirectory.get(config.attachmentsDir);
  if (
    previousSweep === undefined ||
    nowMs - previousSweep >= PENDING_ATTACHMENT_SWEEP_INTERVAL_MS
  ) {
    lastPendingSweepByDirectory.set(config.attachmentsDir, nowMs);
    const swept = sweepStalePendingAttachments({
      attachmentsDir: config.attachmentsDir,
      nowMs,
    });
    if (swept.deleted > 0) {
      yield* Effect.logInfo("Removed expired attachment uploads.", { deleted: swept.deleted });
    }
  }

  const attachmentType = input.type ?? "image";
  const name =
    attachmentType === "file" && isSvgAttachment(input) && !/\.svg$/i.test(input.name)
      ? `${input.name}.svg`
      : input.name;
  const extension = attachmentFileExtension(name);
  const attachmentId =
    resumeParts === null
      ? createPendingAttachmentId(attachmentType === "file" ? extension : undefined)
      : createResumableAttachmentId(resumeParts, extension);
  const expiresAt = nowMs + ATTACHMENT_UPLOAD_URL_TTL_MS;
  const encodedPayload = base64UrlEncode(
    encodeAttachmentUploadClaims({
      version: 1,
      kind: "attachment-upload",
      type: attachmentType,
      attachmentId,
      name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      expiresAt,
      ...(resumeParts === null ? {} : { resumable: true as const }),
    }),
  );

  const signer = yield* AssetSigner.AssetSigner;
  const signature = yield* signer
    .sign(encodedPayload)
    .pipe(Effect.mapError((cause) => new AttachmentUploadSigningKeyError({ cause })));
  return {
    attachmentId,
    relativeUrl: `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/${encodedPayload}.${signature}`,
    expiresAt,
    extension,
  };
});

export const validateAttachmentUploadToken = Effect.fn("AttachmentUpload.validateToken")(function* (
  token: string,
) {
  const [encodedPayload, signature, unexpectedSegment] = token.split(".");
  if (!encodedPayload || !signature || unexpectedSegment) {
    return null;
  }

  const signer = yield* AssetSigner.AssetSigner;
  const verified = yield* signer.verify(encodedPayload, signature).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to load the attachment upload signing key.", { cause }),
    ),
    Effect.orElseSucceed(() => false),
  );
  if (!verified) {
    return null;
  }

  const claims = decodeClaims(encodedPayload);
  if (!claims || claims.expiresAt <= (yield* Clock.currentTimeMillis)) {
    return null;
  }
  return claims;
});

const DEFAULT_MAX_RESERVE_BYTES = 50_000_000_000;
/** A client that lost its connection comes back within this time, or its room goes to others. */
const ROOM_CLAIM_IDLE_MS = 10 * 60_000;
/** How much may arrive between two looks at the drive. */
const ROOM_CHECK_BYTES = 32 * 1024 * 1024;

export interface DiskSpace {
  readonly freeBytes: number;
  readonly totalBytes: number;
}

export const ReadDiskSpace = Context.Reference<(directory: string) => Effect.Effect<DiskSpace>>(
  "t3/assets/AttachmentUpload/ReadDiskSpace",
  {
    defaultValue: () => (directory) =>
      Effect.promise(() =>
        NodeFSP.statfs(directory).then(
          (disk) => {
            const blockSize = fileSystemBlockSize(disk);
            return { freeBytes: disk.bavail * blockSize, totalBytes: disk.blocks * blockSize };
          },
          // A file system that does not report free space must not block uploads.
          () => ({ freeBytes: Number.POSITIVE_INFINITY, totalBytes: 0 }),
        ),
      ),
  },
);

/** What large attachments leave free on their drive for everything else, in GB. */
const reserveSetting = Config.Number("T3CODE_ATTACHMENT_RESERVE_GB").pipe(
  Config.option,
  Effect.orElseSucceed(() => Option.none<number>()),
);

const reserveBytes = Effect.fnUntraced(function* (disk: DiskSpace) {
  const setting = Option.getOrUndefined(yield* reserveSetting);
  return setting !== undefined && setting >= 0
    ? setting * 1_000_000_000
    : Math.min(disk.totalBytes * 0.1, DEFAULT_MAX_RESERVE_BYTES);
});

interface RoomClaim {
  remainingBytes: number;
  usedAt: number;
}

/** Room promised to the large uploads under way, by folder and upload. */
const roomClaims = new Map<string, Map<string, RoomClaim>>();

function claimsIn(directory: string): Map<string, RoomClaim> {
  let claims = roomClaims.get(directory);
  if (!claims) roomClaims.set(directory, (claims = new Map()));
  return claims;
}

/** Others write to the drive too, so an upload under way stops well before the drive is full. */
const isBelowFloor = (disk: DiskSpace, reserve: number, neededBytes: number) =>
  disk.freeBytes - Math.min(neededBytes, ROOM_CHECK_BYTES) < reserve / 3;

const roomPromisedToOthers = (directory: string, uploadId: string, nowMs: number) => {
  const claims = claimsIn(directory);
  let promised = 0;
  for (const [id, claim] of claims) {
    if (nowMs - claim.usedAt > ROOM_CLAIM_IDLE_MS) claims.delete(id);
    else if (id !== uploadId) promised += claim.remainingBytes;
  }
  return promised;
};

/**
 * Promises a large upload the room it still needs, or says how much there is. One that was let in
 * goes on into the reserve, which is there for what others write, and stops at a third of it.
 */
const claimRoom = Effect.fn("AttachmentUpload.claimRoom")(function* (
  directory: string,
  uploadId: string,
  neededBytes: number,
) {
  const nowMs = yield* Clock.currentTimeMillis;
  // An upload that ends while the drive is read may not be in that reading yet.
  const promisedBefore = roomPromisedToOthers(directory, uploadId, nowMs);
  const disk = yield* (yield* ReadDiskSpace)(directory);
  const reserve = yield* reserveBytes(disk);
  const promised = Math.max(promisedBefore, roomPromisedToOthers(directory, uploadId, nowMs));
  const claims = claimsIn(directory);
  const availableBytes = Math.floor(Math.max(0, disk.freeBytes - reserve - promised));
  const isTooFull = isBelowFloor(disk, reserve, neededBytes);
  if (isTooFull || (!claims.has(uploadId) && neededBytes > availableBytes)) {
    claims.delete(uploadId);
    return { ok: false as const, availableBytes, isTooFull };
  }
  claims.set(uploadId, { remainingBytes: neededBytes, usedAt: nowMs });
  return { ok: true as const };
});

const releaseRoom = (directory: string, uploadId: string): void => {
  roomClaims.get(directory)?.delete(uploadId);
};

const isDriveTooFull = Effect.fn("AttachmentUpload.isDriveTooFull")(function* (
  directory: string,
  neededBytes: number,
) {
  const disk = yield* (yield* ReadDiskSpace)(directory);
  return isBelowFloor(disk, yield* reserveBytes(disk), neededBytes);
});

/** Runs a copy within the folder for large files if there is room for one, and gives `None` if not. */
export const withRoomForCopy = Effect.fn("AttachmentUpload.withRoomForCopy")(function* <A, E, R>(
  attachmentsDir: string,
  name: string,
  sizeBytes: number,
  copy: Effect.Effect<A, E, R>,
) {
  const pieces = largeAttachmentPiecesDir(attachmentsDir);
  // A folder that isn't there yet has no free space to read.
  yield* Effect.promise(() => NodeFSP.mkdir(pieces, { recursive: true }).catch(() => undefined));
  const room = yield* claimRoom(pieces, name, sizeBytes);
  if (!room.ok) return Option.none<A>();
  return yield* copy.pipe(
    Effect.asSome,
    Effect.ensuring(Effect.sync(() => releaseRoom(pieces, name))),
  );
});

class UploadRefused extends Schema.TaggedError<UploadRefused>()("UploadRefused", {
  status: Schema.Number,
  detail: Schema.String,
}) {}
const isUploadRefused = Schema.is(UploadRefused);

/**
 * Writes the stream to an open file and gives the size reached. Each write finishes even when the
 * request ends, so the file never holds half a chunk.
 */
const writeUpload = Effect.fnUntraced(function* <E, R>(
  file: FileSystem.File,
  stream: Stream.Stream<Uint8Array, E, R>,
  upload: {
    readonly id: string;
    readonly directory: string;
    readonly offset: number;
    readonly sizeBytes: number;
  },
) {
  const claim = roomClaims.get(upload.directory)?.get(upload.id);
  let at = upload.offset;
  let checkedAt = at;
  yield* Stream.runForEach(
    stream,
    Effect.fnUntraced(function* (chunk) {
      if (at + chunk.byteLength > upload.sizeBytes) {
        return yield* new UploadRefused({
          status: 400,
          detail: `Body was more than the expected ${upload.sizeBytes} bytes.`,
        });
      }
      if (claim && at - checkedAt >= ROOM_CHECK_BYTES) {
        checkedAt = at;
        if (yield* isDriveTooFull(upload.directory, upload.sizeBytes - at))
          return yield* new UploadRefused(NO_ROOM);
      }
      yield* Effect.uninterruptible(file.writeAll(chunk));
      at += chunk.byteLength;
      if (claim) {
        claim.remainingBytes = upload.sizeBytes - at;
        claim.usedAt = yield* Clock.currentTimeMillis;
      }
    }),
  );
  return at;
});

const NO_ROOM = { status: 507, detail: "Not enough disk space for this file." } as const;

const staleOffset = (stored: number) => ({
  status: 409,
  detail: `The server has ${stored} bytes of this file.`,
});

const isDiskFull = (error: unknown) =>
  PlatformError.isPlatformError(error) &&
  error.reason.module === "FileSystem" &&
  error.reason.cause instanceof Error &&
  "code" in error.reason.cause &&
  error.reason.cause.code === "ENOSPC";

const persistFailure = (attachmentId: string) => (cause: unknown) => {
  if (isUploadRefused(cause))
    return Effect.succeed({ ok: false as const, status: cause.status, detail: cause.detail });
  return isDiskFull(cause)
    ? Effect.succeed({ ok: false as const, ...NO_ROOM })
    : Effect.logError("Failed to persist attachment upload.", { attachmentId, cause }).pipe(
        Effect.as({ ok: false as const, status: 500, detail: "Failed to persist upload." }),
      );
};

export type AppendAttachmentUploadResult =
  | { readonly ok: true; readonly receivedBytes: number }
  | { readonly ok: false; readonly status: number; readonly detail: string };

/**
 * Adds a piece to a resumable upload, and publishes the file once it is complete. A piece that
 * breaks off keeps what arrived; the client asks for the offset again and goes on from there.
 */
export const appendAttachmentUpload = Effect.fn("AttachmentUpload.append")(function* <E, R>(
  claims: AttachmentUploadClaims,
  offset: number,
  body: Stream.Stream<Uint8Array, E, R>,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = resumablePaths(config.attachmentsDir, {
    attachmentId: claims.attachmentId,
    extension: attachmentFileExtension(claims.name),
    sizeBytes: claims.sizeBytes,
  });
  if (!paths) {
    return { ok: false, status: 500, detail: "Failed to resolve attachment path." } as const;
  }
  const { pieces } = paths.folders;
  const appended = yield* asOnlyWriter(
    paths.partPath,
    Effect.gen(function* () {
      if ((yield* storedSize(paths.finalPath)) === claims.sizeBytes) return claims.sizeBytes;
      const stored = (yield* storedSize(paths.partPath)) ?? 0;
      if (stored !== offset) {
        return yield* new UploadRefused(staleOffset(stored));
      }
      if (isLargeUpload(claims.sizeBytes)) {
        const room = yield* claimRoom(pieces, claims.attachmentId, claims.sizeBytes - offset);
        if (!room.ok) {
          if (room.isTooFull) yield* dropPieces(paths);
          return yield* new UploadRefused(NO_ROOM);
        }
      }
      const received = yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fileSystem.open(paths.partPath, { flag: "a" });
          // The sweep may have removed old pieces since the look above.
          const opened = Number((yield* file.stat).size);
          if (opened !== offset) return yield* new UploadRefused(staleOffset(opened));
          const size = yield* writeUpload(file, body, {
            id: claims.attachmentId,
            directory: pieces,
            offset,
            sizeBytes: claims.sizeBytes,
          });
          yield* file.sync;
          return size;
        }),
      ).pipe(
        Effect.tapError((error) =>
          isUploadRefused(error) && error.status === NO_ROOM.status
            ? Effect.andThen(
                dropPieces(paths),
                Effect.sync(() => releaseRoom(pieces, claims.attachmentId)),
              )
            : Effect.void,
        ),
      );
      if (received === claims.sizeBytes) {
        yield* publishResumableUpload(paths, received);
        releaseRoom(pieces, claims.attachmentId);
      }
      return received;
    }),
  ).pipe(
    Effect.map(
      Option.match({
        onNone: () => ({
          ok: false as const,
          status: 409,
          detail: "A newer request took over this upload.",
        }),
        onSome: (receivedBytes) => ({ ok: true as const, receivedBytes }),
      }),
    ),
    Effect.catch(persistFailure(claims.attachmentId)),
  );
  return appended satisfies AppendAttachmentUploadResult;
});

export type StoreAttachmentUploadResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly detail: string };

export const storeAttachmentUpload = Effect.fn("AttachmentUpload.store")(function* (
  claims: AttachmentUploadClaims,
  body: Uint8Array | HttpServerRequest.HttpServerRequest["stream"],
) {
  if (body instanceof Uint8Array && body.byteLength !== claims.sizeBytes) {
    return {
      ok: false,
      status: 400,
      detail: `Body was ${body.byteLength} bytes, expected ${claims.sizeBytes}.`,
    } satisfies StoreAttachmentUploadResult;
  }

  const config = yield* ServerConfig.ServerConfig;
  const extension =
    claims.type === "file"
      ? attachmentFileExtension(claims.name)
      : inferImageExtension({ mimeType: claims.mimeType, fileName: claims.name });
  const relativePath = `${claims.attachmentId}${extension}`;
  const folders = uploadFolders(config.attachmentsDir, claims.sizeBytes);
  const finalPath = resolveAttachmentRelativePath({ attachmentsDir: folders.final, relativePath });
  const random = yield* SecureRandom.SecureRandom;
  const partId = yield* random.uuidV4();
  const partPath = resolveAttachmentRelativePath({
    attachmentsDir: folders.pieces,
    relativePath: `${relativePath}.${partId}.part`,
  });
  if (!finalPath || !partPath) {
    return { ok: false, status: 500, detail: "Failed to resolve attachment path." };
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const bodyStream = body instanceof Uint8Array ? Stream.make(body) : body;
  return yield* Effect.gen(function* () {
    // Made first, so a new attachments directory still gets its free space checked.
    yield* makeUploadFolders(folders);
    if (isLargeUpload(claims.sizeBytes)) {
      const room = yield* claimRoom(folders.pieces, partId, claims.sizeBytes);
      if (!room.ok) return yield* new UploadRefused(NO_ROOM);
    }
    const receivedBytes = yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(partPath, { flag: "wx" });
        return yield* writeUpload(file, bodyStream, {
          id: partId,
          directory: folders.pieces,
          offset: 0,
          sizeBytes: claims.sizeBytes,
        });
      }),
    );
    if (receivedBytes !== claims.sizeBytes) {
      return yield* new UploadRefused({
        status: 400,
        detail: `Body was ${receivedBytes} bytes, expected ${claims.sizeBytes}.`,
      });
    }
    // Publishing without replacement keeps an upload and its cached text immutable.
    const published = yield* fileSystem.link(partPath, finalPath).pipe(
      Effect.as(true),
      Effect.catch((error) => {
        if (error.reason._tag === "AlreadyExists") return Effect.succeed(false);
        return Effect.tryPromise({
          try: () => NodeFSP.copyFile(partPath, finalPath, NodeFSP.constants.COPYFILE_EXCL),
          catch: (cause) =>
            PlatformError.systemError({
              _tag:
                cause instanceof Error && "code" in cause && cause.code === "EEXIST"
                  ? "AlreadyExists"
                  : "Unknown",
              module: "FileSystem",
              method: "copyFile",
              pathOrDescriptor: finalPath,
              cause,
            }),
        }).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => error.reason._tag === "AlreadyExists",
            () => Effect.succeed(false),
          ),
        );
      }),
    );
    if (!published) {
      if (Number((yield* fileSystem.stat(finalPath)).size) !== receivedBytes) {
        return { ok: false, status: 409, detail: "Attachment already uploaded." };
      }
      const hashes = yield* Effect.forEach([partPath, finalPath], (file) =>
        fileSystem.stream(file).pipe(
          Stream.runFold(
            () => NodeCrypto.createHash("sha256"),
            (hash, chunk) => hash.update(chunk),
          ),
          Effect.map((hash) => hash.digest("hex")),
        ),
      );
      if (hashes[0] !== hashes[1]) {
        return { ok: false, status: 409, detail: "Attachment already uploaded." };
      }
    }
    const documents = yield* DocumentText.DocumentText;
    yield* documents.ensure(finalPath);
    return { ok: true } satisfies StoreAttachmentUploadResult;
  }).pipe(
    Effect.catch(persistFailure(claims.attachmentId)),
    Effect.ensuring(
      fileSystem
        .remove(partPath, { force: true })
        .pipe(
          Effect.ignore,
          Effect.andThen(Effect.sync(() => releaseRoom(folders.pieces, partId))),
        ),
    ),
  );
});

export const deletePendingAttachment = Effect.fn("AttachmentUpload.deletePending")(function* (
  attachmentId: string,
) {
  if (parseThreadSegmentFromAttachmentId(attachmentId) !== PENDING_ATTACHMENT_THREAD_SEGMENT) {
    return;
  }

  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const extension = parseAttachmentFileExtension(attachmentId);
  // Its size, and so its folder, is not known here.
  for (const sizeBytes of extension ? [0, Number.POSITIVE_INFINITY] : []) {
    const paths = resumablePaths(config.attachmentsDir, {
      attachmentId,
      extension: `.${extension}`,
      sizeBytes,
    });
    if (!paths) continue;
    yield* asOnlyWriter(
      paths.partPath,
      fileSystem
        .remove(paths.partPath, { force: true })
        .pipe(
          Effect.ignore,
          Effect.andThen(Effect.sync(() => releaseRoom(paths.folders.pieces, attachmentId))),
        ),
    );
  }
  const attachmentPath = resolveAttachmentPathById({
    attachmentsDir: config.attachmentsDir,
    attachmentId,
  });
  if (!attachmentPath) {
    return;
  }

  yield* Effect.forEach(
    attachmentStoragePaths(attachmentPath),
    (path) => fileSystem.remove(path, { force: true }).pipe(Effect.ignore),
    { discard: true },
  );
});
