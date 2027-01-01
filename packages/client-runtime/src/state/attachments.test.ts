import { describe, expect, it } from "@effect/vitest";
import {
  AttachmentStorageFullError,
  type AttachmentCreateClientUploadUrlResult,
} from "@t3tools/contracts/assets";
import type {
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
} from "@t3tools/contracts/assets";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { AtomCommand } from "./runtime.ts";
import {
  addedOrderIndex,
  beginAttachmentAddition,
  endAttachmentAddition,
  insertInAddedOrder,
  previewFileMimeType,
  runAttachmentUploadCycle,
  runResumableUpload,
  type UploadPieceAnswer,
} from "./attachments.ts";

const environmentId = EnvironmentId.make("environment-1");
const registry = {} as AtomRegistry.AtomRegistry;

type CreateUploadUrlCommand = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: AttachmentCreateUploadUrlInput },
  AttachmentCreateUploadUrlResult,
  never
>;

type RemoveCommand = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: AttachmentDeleteInput },
  unknown,
  never
>;

function makeCreateUploadUrl(attachmentId: string): CreateUploadUrlCommand {
  return {
    label: "test:create-upload-url",
    run: () =>
      Effect.succeed({
        attachmentId,
        relativeUrl: `/api/attachments/upload/${attachmentId}`,
        expiresAt: 1,
      }),
  };
}

const removeCalls: string[] = [];
const remove: RemoveCommand = {
  label: "test:remove",
  run: (_registry, input) =>
    Effect.sync(() => {
      removeCalls.push(input.input.attachmentId);
    }),
};

const uploadInput: AttachmentCreateUploadUrlInput = {
  type: "file",
  name: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 3,
};

describe("runResumableUpload", () => {
  /** A server that stores what it is sent, except where a test's `answers` say otherwise. */
  interface Server {
    stored: number;
    answers?: Array<() => UploadPieceAnswer | null>;
    mint?: () => Effect.Effect<AttachmentCreateClientUploadUrlResult, AttachmentStorageFullError>;
  }
  const uploadTo = (server: Server) => {
    const pieces: Array<{ offset: number; length: number }> = [];
    let mints = 0;
    const run = runResumableUpload({
      registry,
      createUploadUrl: {
        label: "test:create-upload-url",
        run: (_registry, { input }) =>
          Effect.suspend(() => {
            mints += 1;
            expect(input).toMatchObject({ type: "file", resumeKey: "draft-file" });
            return (
              server.mint?.() ??
              Effect.succeed({
                attachmentId: "pending-big",
                relativeUrl: "/upload/token",
                expiresAt: 1,
                receivedBytes: server.stored,
              })
            );
          }),
      },
      environmentId,
      upload: { ...uploadInput, sizeBytes: 100 },
      resumeKey: "draft-file",
      pieceBytes: () => 40,
      onMinted: () => {},
      onProgress: () => {},
      onConnectionLost: () => {},
      resolveUploadUrl: (relativeUrl) => `https://environment.test${relativeUrl}`,
      sendPiece: ({ url, offset, length }) =>
        Effect.sync(() => {
          expect(url).toBe(`https://environment.test/upload/token?offset=${offset}`);
          pieces.push({ offset, length });
          const answer = server.answers?.shift();
          if (answer) return answer();
          server.stored = offset + length;
          return { status: 200, receivedBytes: server.stored };
        }),
    });
    return { run, pieces, mints: () => mints };
  };

  it.effect("goes on from what the server kept, however long the connection is gone", () =>
    Effect.gen(function* () {
      const server: Server = {
        stored: 0,
        answers: [
          () => ({ status: 200, receivedBytes: (server.stored = 40) }),
          // Half of this piece arrives, then a day without a connection and a restarting server.
          () => ((server.stored = 55), null),
          ...Array.from({ length: 200 }, () => () => null),
          () => ({ status: 503, receivedBytes: null }),
        ],
      };
      const upload = uploadTo(server);
      const fiber = yield* Effect.forkChild(upload.run);
      yield* TestClock.adjust("2 hours");
      expect(yield* Fiber.join(fiber)).toEqual({
        status: "uploaded",
        attachmentId: "pending-big",
      });
      expect(upload.pieces.slice(0, 3)).toEqual([
        { offset: 0, length: 40 },
        { offset: 40, length: 40 },
        { offset: 55, length: 40 },
      ]);
      expect(upload.pieces.at(-1)).toEqual({ offset: 95, length: 5 });
    }),
  );

  it.effect("sends nothing when an earlier try got the whole file across", () =>
    Effect.gen(function* () {
      const upload = uploadTo({ stored: 100 });
      expect(yield* upload.run).toMatchObject({ status: "uploaded" });
      expect(upload.pieces).toEqual([]);
    }),
  );

  it.effect("stops with the server's reason when its drive is too full", () =>
    Effect.gen(function* () {
      const full = new AttachmentStorageFullError({ neededBytes: 100, availableBytes: 7 });
      const refused = uploadTo({ stored: 0, mint: () => Effect.fail(full) });
      expect(yield* refused.run).toEqual({
        status: "failed",
        step: "mint",
        attachmentId: null,
        error: full,
      });
      expect(refused.pieces).toEqual([]);
    }),
  );

  it.effect("gives up on a server that keeps refusing a piece", () =>
    Effect.gen(function* () {
      const upload = uploadTo({
        stored: 0,
        answers: Array.from({ length: 50 }, () => () => ({ status: 500, receivedBytes: null })),
      });
      const fiber = yield* Effect.forkChild(upload.run);
      yield* TestClock.adjust("10 minutes");
      expect(yield* Fiber.join(fiber)).toMatchObject({ status: "failed", step: "transfer" });
      expect(upload.pieces).toHaveLength(6);
    }),
  );
});

describe("runAttachmentUploadCycle", () => {
  it.effect("aborts the transfer and deletes the fresh mint when interrupted", () =>
    Effect.gen(function* () {
      removeCalls.length = 0;
      const transferStarted = Promise.withResolvers<void>();
      let aborted = false;
      const cycle = yield* Effect.forkChild(
        runAttachmentUploadCycle({
          registry,
          createUploadUrl: makeCreateUploadUrl("pending-cancelled"),
          remove,
          environmentId,
          upload: uploadInput,
          resolveUploadUrl: () => "https://environment.test/upload",
          transport: () =>
            Effect.callback<void>(() => {
              transferStarted.resolve();
              return Effect.sync(() => {
                aborted = true;
              });
            }),
        }),
      );
      yield* Effect.promise(() => transferStarted.promise);
      yield* Fiber.interrupt(cycle);

      expect(aborted).toBe(true);
      expect(removeCalls).toEqual(["pending-cancelled"]);
    }),
  );

  it.effect("keeps the minted id on transfer failure so the caller can retry or release", () =>
    Effect.gen(function* () {
      removeCalls.length = 0;
      const result = yield* runAttachmentUploadCycle({
        registry,
        createUploadUrl: makeCreateUploadUrl("pending-failed"),
        remove,
        environmentId,
        upload: uploadInput,
        resolveUploadUrl: () => "https://environment.test/upload",
        transport: () => Effect.fail({ _tag: "UploadRejected", status: 413 } as const),
      });

      expect(result).toMatchObject({
        status: "failed",
        step: "transfer",
        attachmentId: "pending-failed",
      });
      expect(removeCalls).toEqual([]);
    }),
  );
});

describe("previewFileMimeType", () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  it("reads a generic image's type from its bytes and keeps any definite type", () => {
    expect(
      previewFileMimeType({ kind: "image", reportedType: "application/octet-stream", head: png }),
    ).toBe("image/png");
    expect(previewFileMimeType({ kind: "image", reportedType: "", head: png })).toBe("image/png");
    expect(previewFileMimeType({ kind: "image", reportedType: "image/jpeg; q=1", head: png })).toBe(
      "image/jpeg",
    );
    expect(
      previewFileMimeType({ kind: "video", reportedType: "application/octet-stream", head: png }),
    ).toBe("application/octet-stream");
  });
});

describe("insertInAddedOrder", () => {
  const item = (id: string) => ({ id });
  const ids = (held: ReadonlyArray<{ readonly id: string }>) => held.map(({ id }) => id);

  it("puts a slow attachment ahead of the ones added while it was preparing", () => {
    const slow = beginAttachmentAddition();
    const slower = beginAttachmentAddition();
    const fast = beginAttachmentAddition();
    let held = insertInAddedOrder([item("before")], [item("fast")], fast);
    endAttachmentAddition(fast);
    // With no addition, like a path nobody wired up, it is appended.
    held = insertInAddedOrder(held, [item("unprepared")]);
    expect(ids(held)).toEqual(["before", "fast", "unprepared"]);
    // A preparing tile is drawn where its attachment will land.
    expect(addedOrderIndex(held, slower)).toBe(1);

    held = insertInAddedOrder(held, [item("slower-1"), item("slower-2")], slower);
    endAttachmentAddition(slower);
    held = insertInAddedOrder(held, [item("slow")], slow);
    endAttachmentAddition(slow);

    expect(ids(held)).toEqual(["before", "slow", "slower-1", "slower-2", "fast", "unprepared"]);
  });

  it("keeps a preparing attachment behind ones moved or restored into the draft meanwhile", () => {
    const slow = beginAttachmentAddition();
    // Added before `slow`, and only now back in the draft: a move or a restore has no addition.
    const held = insertInAddedOrder([], [item("earlier")]);

    expect(ids(insertInAddedOrder(held, [item("slow")], slow))).toEqual(["earlier", "slow"]);
    endAttachmentAddition(slow);
  });

  it("appends when nothing was added meanwhile, also after its addition has ended", () => {
    const first = beginAttachmentAddition();
    const second = beginAttachmentAddition();
    endAttachmentAddition(first);
    const held = insertInAddedOrder([item("held")], [item("first")], first);

    expect(ids(insertInAddedOrder(held, [item("second")], second))).toEqual([
      "held",
      "first",
      "second",
    ]);
    endAttachmentAddition(second);
  });
});
