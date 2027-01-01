import * as AssetSigner from "./AssetSigner.ts";
import * as DocumentText from "../provider/DocumentText.ts";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import { docxFixture, docxParagraph } from "../../testkit/docxFixture.ts";
import {
  extractedTextPath,
  largeAttachmentPiecesDir,
  largeAttachmentsDir,
} from "../attachmentPaths.ts";
import { sweepStalePendingAttachments } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import {
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import {
  ATTACHMENT_UPLOAD_ROUTE_PREFIX,
  deletePendingAttachment,
  appendAttachmentUpload,
  issueAttachmentUploadUrl,
  issueClientAttachmentUploadUrl,
  ReadDiskSpace,
  storeAttachmentUpload,
  validateAttachmentUploadToken,
} from "./AttachmentUpload.ts";

const layerTest = AssetSigner.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-attachment-upload-" })),
  Layer.provideMerge(
    DocumentText.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

const uploadInput = {
  name: "screenshot.png",
  mimeType: "image/png",
  sizeBytes: 6,
} as const;

describe("AttachmentUpload", () => {
  it.effect.each([false, true])(
    "persists and replays immutable uploads (hard links unsupported: %s)",
    (unsupported) =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const store = (claims: Parameters<typeof storeAttachmentUpload>[0], bytes: Uint8Array) =>
          storeAttachmentUpload(claims, bytes).pipe(
            Effect.provideService(
              FileSystem.FileSystem,
              unsupported
                ? {
                    ...fileSystem,
                    link: () =>
                      Effect.fail(
                        PlatformError.systemError({
                          _tag: "Unknown",
                          module: "FileSystem",
                          method: "link",
                        }),
                      ),
                  }
                : fileSystem,
            ),
          );
        const bytes = docxFixture(docxParagraph("Violet crates: 19"));
        const issued = yield* issueAttachmentUploadUrl({
          type: "file",
          name: "cargo.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: bytes.length,
        });
        const claims = yield* validateAttachmentUploadToken(
          issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length),
        );
        if (!claims) throw new Error("Expected upload claims");
        expect(yield* store(claims, bytes)).toEqual({ ok: true });
        expect(yield* store(claims, bytes)).toEqual({ ok: true });
        const filePath = path.join(config.attachmentsDir, `${issued.attachmentId}.docx`);
        const sidecar = extractedTextPath(filePath);
        expect(yield* fileSystem.readFileString(sidecar)).toContain("Violet crates: 19");
        const replacement = docxFixture(docxParagraph("Violet crates: 28"));
        expect(yield* store(claims, replacement)).toMatchObject({
          ok: false,
          status: 409,
        });
        expect(yield* fileSystem.readFile(filePath)).toEqual(Buffer.from(bytes));
        expect(yield* fileSystem.readFileString(sidecar)).toContain("Violet crates: 19");
        const claimed = yield* claimPendingAttachments({
          threadId: "document-thread",
          attachments: [
            {
              type: "file",
              id: ChatAttachmentId.make(issued.attachmentId),
              name: claims.name,
              mimeType: claims.mimeType,
              sizeBytes: bytes.length,
            },
          ],
        });
        expect(claimed.claimedPaths).toHaveLength(2);
        expect(yield* fileSystem.readFileString(claimed.claimedPaths[1]!)).toContain(
          "Violet crates: 19",
        );
        yield* deletePendingAttachment(issued.attachmentId);
        expect(yield* fileSystem.exists(filePath)).toBe(false);
        expect(yield* fileSystem.exists(sidecar)).toBe(false);
        expect(yield* fileSystem.exists(claimed.claimedPaths[1]!)).toBe(true);
        yield* releaseClaimedAttachments(claimed.claimedPaths);
        expect(yield* fileSystem.exists(claimed.claimedPaths[1]!)).toBe(false);
      }).pipe(Effect.provide(layerTest)),
  );
  it.effect("rejects tampered and malformed upload tokens", () =>
    Effect.gen(function* () {
      const issued = yield* issueAttachmentUploadUrl(uploadInput);
      const token = issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length);
      const [payload, signature] = token.split(".");

      expect(yield* validateAttachmentUploadToken(`${payload}x.${signature}`)).toBeNull();
      expect(yield* validateAttachmentUploadToken(`${token}.extra`)).toBeNull();
      expect(yield* validateAttachmentUploadToken("garbage")).toBeNull();
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("stores the expected bytes without leaving temporary files", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const issued = yield* issueAttachmentUploadUrl(uploadInput);
      const token = issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length);
      const claims = yield* validateAttachmentUploadToken(token);
      if (!claims) {
        throw new Error("Expected valid upload claims.");
      }

      expect(yield* storeAttachmentUpload(claims, new Uint8Array([1, 2, 3]))).toMatchObject({
        ok: false,
        status: 400,
      });
      expect(yield* storeAttachmentUpload(claims, new Uint8Array(6))).toEqual({ ok: true });
      expect(
        yield* fileSystem.exists(path.join(config.attachmentsDir, `${issued.attachmentId}.png`)),
      ).toBe(true);
      expect(
        (yield* fileSystem.readDirectory(config.attachmentsDir)).filter((entry) =>
          entry.endsWith(".part"),
        ),
      ).toEqual([]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("streams generic files to a path with their original extension", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const issued = yield* issueAttachmentUploadUrl({
        type: "file",
        name: "report.PDF",
        mimeType: "application/pdf",
        sizeBytes: 6,
      });
      const token = issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length);
      const claims = yield* validateAttachmentUploadToken(token);
      if (!claims) {
        throw new Error("Expected valid upload claims.");
      }

      expect(
        yield* storeAttachmentUpload(
          claims,
          Stream.make(new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])),
        ),
      ).toEqual({ ok: true });
      expect(issued.attachmentId).toMatch(/-pdf$/);
      expect(
        yield* fileSystem.readFile(path.join(config.attachmentsDir, `${issued.attachmentId}.pdf`)),
      ).toEqual(Buffer.from([1, 2, 3, 4, 5, 6]));

      yield* deletePendingAttachment(issued.attachmentId);
      expect(yield* fileSystem.readDirectory(config.attachmentsDir)).toEqual([]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("removes partial streamed uploads that exceed their signed size", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const issued = yield* issueAttachmentUploadUrl(uploadInput);
      const token = issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length);
      const claims = yield* validateAttachmentUploadToken(token);
      if (!claims) {
        throw new Error("Expected valid upload claims.");
      }

      expect(yield* storeAttachmentUpload(claims, Stream.make(new Uint8Array(7)))).toMatchObject({
        ok: false,
        status: 400,
      });
      expect(yield* fileSystem.readDirectory(config.attachmentsDir)).toEqual([]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("deletes pending uploads without deleting thread-owned copies", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uuid = "00000000-0000-4000-8000-0000000000dd";
      const pendingPath = path.join(config.attachmentsDir, `pending-${uuid}.png`);
      const claimedPath = path.join(config.attachmentsDir, `thread-1-${uuid}.png`);
      yield* fileSystem.writeFileString(pendingPath, "pixels");
      yield* fileSystem.writeFileString(claimedPath, "pixels");

      yield* deletePendingAttachment(`pending-${uuid}`);
      yield* deletePendingAttachment(`pending-${uuid}`);
      yield* deletePendingAttachment(`thread-1-${uuid}`);

      expect(yield* fileSystem.exists(pendingPath)).toBe(false);
      expect(yield* fileSystem.exists(claimedPath)).toBe(true);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("counts large uploads in progress against the free disk space", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    // One byte short of two uploads once the first has written one, on top of the tenth of the drive that stays free.
    const totalBytes = 1_000_000_000;
    const disk = { freeBytes: sizeBytes * 2 + totalBytes / 10 - 2, totalBytes };
    return Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const largeClaims = Effect.fn(function* (name: string) {
        const issued = yield* issueAttachmentUploadUrl({
          type: "file",
          name,
          mimeType: "video/mp4",
          sizeBytes,
        });
        const claims = yield* validateAttachmentUploadToken(
          issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length),
        );
        if (!claims) {
          throw new Error("Expected valid upload claims.");
        }
        return claims;
      });

      // The first upload keeps room for the bytes it still expects.
      const reading = yield* Deferred.make<void>();
      const first = yield* storeAttachmentUpload(
        yield* largeClaims("first.mp4"),
        Stream.make(new Uint8Array(1)).pipe(
          Stream.concat(
            Stream.fromEffect(Deferred.succeed(reading, undefined)).pipe(
              Stream.flatMap(() => Stream.never),
            ),
          ),
        ),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(reading);

      const second = yield* largeClaims("second.mp4");
      expect(
        yield* storeAttachmentUpload(second, Stream.die("A refused upload must not be read.")),
      ).toMatchObject({ ok: false, status: 507 });

      // An interrupted upload gives its room back, so the next one is read.
      yield* Fiber.interrupt(first);
      expect(yield* storeAttachmentUpload(second, Stream.make(new Uint8Array(1)))).toMatchObject({
        ok: false,
        status: 400,
      });

      // An upload finishing while free disk space is sampled still counts against the sample.
      const racingReads = yield* Deferred.make<void>();
      const racing = yield* storeAttachmentUpload(
        yield* largeClaims("racing.mp4"),
        Stream.fromEffect(Deferred.succeed(racingReads, undefined)).pipe(
          Stream.flatMap(() => Stream.never),
        ),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(racingReads);
      const sampling = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const paused = yield* storeAttachmentUpload(
        yield* largeClaims("paused.mp4"),
        Stream.die("A refused upload must not be read."),
      ).pipe(
        Effect.provideService(ReadDiskSpace, () =>
          Deferred.succeed(sampling, undefined).pipe(
            Effect.andThen(Deferred.await(resume)),
            Effect.as(disk),
          ),
        ),
        Effect.forkChild,
      );
      yield* Deferred.await(sampling);
      yield* Fiber.interrupt(racing);
      yield* Deferred.succeed(resume, undefined);
      expect(yield* Fiber.join(paused)).toMatchObject({ ok: false, status: 507 });
      expect(
        yield* fileSystem.readDirectory(largeAttachmentPiecesDir(config.attachmentsDir)),
      ).toEqual([]);
      expect(yield* fileSystem.readDirectory(largeAttachmentsDir(config.attachmentsDir))).toEqual([
        ".cache",
      ]);
    }).pipe(
      Effect.provideService(ReadDiskSpace, () => Effect.succeed(disk)),
      Effect.provide(layerTest),
    );
  });

  const LARGE_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 6;
  const resumable = (sizeBytes = 6, resumeKey = "draft-1:17") =>
    ({ type: "file", name: "trip.mp4", mimeType: "video/mp4", sizeBytes, resumeKey }) as const;
  const claimsOf = Effect.fnUntraced(function* (issued: { readonly relativeUrl: string }) {
    const claims = yield* validateAttachmentUploadToken(
      issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length),
    );
    if (!claims) throw new Error("Expected valid upload claims.");
    return claims;
  });
  const bytes = (text: string) => Stream.make(new TextEncoder().encode(text));

  it.effect("goes on with an upload that broke off, and only for its own session", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const first = yield* issueClientAttachmentUploadUrl(resumable(), "session-a");
      expect(first).toMatchObject({ receivedBytes: 0 });
      const claims = yield* claimsOf(first);

      // The connection drops in the middle of a piece: what arrived counts.
      expect(
        yield* appendAttachmentUpload(
          claims,
          0,
          bytes("abc").pipe(Stream.concat(Stream.fail("connection lost"))),
        ),
      ).toMatchObject({ ok: false, status: 500 });
      expect(yield* appendAttachmentUpload(claims, 0, bytes("abc"))).toMatchObject({
        ok: false,
        status: 409,
      });

      expect(yield* issueClientAttachmentUploadUrl(resumable(), "session-b")).toMatchObject({
        receivedBytes: 0,
      });
      const again = yield* issueClientAttachmentUploadUrl(resumable(), "session-a");
      expect(again).toMatchObject({ attachmentId: first.attachmentId, receivedBytes: 3 });
      expect(yield* appendAttachmentUpload(yield* claimsOf(again), 3, bytes("defg"))).toMatchObject(
        {
          ok: false,
          status: 400,
        },
      );
      expect(yield* appendAttachmentUpload(yield* claimsOf(again), 3, bytes("def"))).toEqual({
        ok: true,
        receivedBytes: 6,
      });
      expect(
        yield* fileSystem.readFileString(
          path.join(config.attachmentsDir, `${first.attachmentId}.mp4`),
        ),
      ).toBe("abcdef");
      // An answer that got lost: the client asks once more and hears that it is done.
      expect(yield* issueClientAttachmentUploadUrl(resumable(), "session-a")).toMatchObject({
        receivedBytes: 6,
      });
      expect(yield* appendAttachmentUpload(claims, 3, Stream.empty)).toEqual({
        ok: true,
        receivedBytes: 6,
      });
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("publishes an upload whose server stopped after the last byte", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { attachmentId } = yield* issueClientAttachmentUploadUrl(resumable(), "session");
      const finalPath = path.join(config.attachmentsDir, `${attachmentId}.mp4`);
      yield* fileSystem.writeFileString(`${finalPath}.part`, "abcdef");
      expect(yield* issueClientAttachmentUploadUrl(resumable(), "session")).toMatchObject({
        receivedBytes: 6,
      });
      expect(yield* fileSystem.readFileString(finalPath)).toBe("abcdef");
      expect(yield* fileSystem.exists(`${finalPath}.part`)).toBe(false);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lets a client that is back take over from its own dead request", () =>
    Effect.gen(function* () {
      const issued = yield* issueClientAttachmentUploadUrl(resumable(), "session");
      const claims = yield* claimsOf(issued);
      const reading = yield* Deferred.make<void>();
      const dead = yield* appendAttachmentUpload(
        claims,
        0,
        bytes("abc").pipe(
          Stream.concat(
            Stream.fromEffect(Deferred.succeed(reading, undefined)).pipe(
              Stream.flatMap(() => Stream.never),
            ),
          ),
        ),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(reading);
      expect(yield* issueClientAttachmentUploadUrl(resumable(), "session")).toMatchObject({
        receivedBytes: 3,
      });
      expect(yield* Fiber.join(dead)).toMatchObject({ ok: false, status: 409 });
      expect(yield* appendAttachmentUpload(claims, 3, bytes("def"))).toMatchObject({ ok: true });
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps large files in their own folder and hard-links them into the thread", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const elsewhere = path.join(yield* fileSystem.makeTempDirectoryScoped(), "large");
      const large = largeAttachmentsDir(config.attachmentsDir);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.symlink(elsewhere, large);

      // The other drive is missing: nothing may land on the database's.
      expect(
        yield* Effect.flip(issueClientAttachmentUploadUrl(resumable(LARGE_BYTES), "session")),
      ).toMatchObject({ _tag: "AttachmentStorageUnavailableError" });
      expect(yield* fileSystem.exists(elsewhere)).toBe(false);

      yield* fileSystem.makeDirectory(elsewhere);
      const issued = yield* issueClientAttachmentUploadUrl(resumable(LARGE_BYTES), "session");
      const claims = yield* claimsOf(issued);
      const content = new Uint8Array(LARGE_BYTES).fill(7);
      expect(
        yield* appendAttachmentUpload(claims, 0, Stream.make(content.subarray(0, 1024))),
      ).toEqual({ ok: true, receivedBytes: 1024 });
      expect(yield* fileSystem.readDirectory(path.join(elsewhere, ".cache"))).toEqual([
        `${issued.attachmentId}.mp4.part`,
      ]);
      yield* appendAttachmentUpload(claims, 1024, Stream.make(content.subarray(1024)));

      const claimed = yield* claimPendingAttachments({
        threadId: "video-thread",
        attachments: [
          {
            type: "file",
            id: ChatAttachmentId.make(issued.attachmentId),
            name: claims.name,
            mimeType: claims.mimeType,
            sizeBytes: LARGE_BYTES,
          },
        ],
      });
      const [claimedPath] = claimed.claimedPaths;
      expect(path.dirname(claimedPath!)).toBe(large);
      const info = yield* fileSystem.stat(claimedPath!);
      expect(Number(info.size)).toBe(LARGE_BYTES);
      expect(info.ino).toEqual(
        (yield* fileSystem.stat(path.join(large, `${issued.attachmentId}.mp4`))).ino,
      );
      expect(
        (yield* fileSystem.readDirectory(config.attachmentsDir)).filter((name) => name !== "large"),
      ).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("refuses a file the drive has no room for before it is sent", () => {
    let freeBytes = 200_000_000;
    return Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const failure = yield* Effect.flip(
        issueClientAttachmentUploadUrl(resumable(150_000_000), "session"),
      );
      expect(failure).toMatchObject({
        _tag: "AttachmentStorageFullError",
        neededBytes: 150_000_000,
        availableBytes: 100_000_000,
      });

      // Something else fills the drive while the file arrives: it stops and gives its room back.
      const issued = yield* issueClientAttachmentUploadUrl(resumable(90_000_000), "session");
      const claims = yield* claimsOf(issued);
      const piece = new Uint8Array(1024 * 1024);
      expect(yield* appendAttachmentUpload(claims, 0, Stream.make(piece))).toMatchObject({
        ok: true,
      });
      // It was let in, so it may use the reserve, but not the last third of it.
      freeBytes = 70_000_000;
      expect(
        yield* appendAttachmentUpload(claims, piece.byteLength, Stream.make(piece)),
      ).toMatchObject({ ok: true });
      expect(yield* issueClientAttachmentUploadUrl(resumable(90_000_000), "session")).toMatchObject(
        { receivedBytes: 2 * piece.byteLength },
      );
      freeBytes = 30_000_000;
      expect(
        yield* appendAttachmentUpload(
          claims,
          2 * piece.byteLength,
          Stream.die("Must not be read."),
        ),
      ).toMatchObject({ ok: false, status: 507 });
      expect(
        yield* fileSystem.readDirectory(largeAttachmentPiecesDir(config.attachmentsDir)),
      ).toEqual([]);
    }).pipe(
      Effect.provideService(ReadDiskSpace, () =>
        Effect.sync(() => ({ freeBytes, totalBytes: 1_000_000_000 })),
      ),
      Effect.provide(layerTest),
    );
  });

  it.effect("clears pieces a day after the last one, and keeps finished files", () =>
    Effect.gen(function* () {
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const issued = yield* issueClientAttachmentUploadUrl(resumable(LARGE_BYTES), "session");
      const claims = yield* claimsOf(issued);
      yield* appendAttachmentUpload(claims, 0, bytes("abc"));
      const part = path.join(
        largeAttachmentPiecesDir(attachmentsDir),
        `${issued.attachmentId}.mp4.part`,
      );
      const finished = path.join(
        largeAttachmentsDir(attachmentsDir),
        "video-thread-00000000-0000-4000-8000-000000000001-mp4.mp4",
      );
      yield* fileSystem.writeFileString(finished, "kept");
      yield* fileSystem.utimes(finished, 0, 0);
      const last = Number((yield* fileSystem.stat(part)).mtime.pipe(Option.getOrThrow));
      const hour = 60 * 60_000;
      sweepStalePendingAttachments({ attachmentsDir, nowMs: last + 23 * hour });
      expect(yield* fileSystem.exists(part)).toBe(true);
      sweepStalePendingAttachments({ attachmentsDir, nowMs: last + 25 * hour });
      expect(yield* fileSystem.exists(part)).toBe(false);
      expect(yield* fileSystem.exists(finished)).toBe(true);
    }).pipe(Effect.provide(layerTest)),
  );
});
