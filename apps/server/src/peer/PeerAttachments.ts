import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import { largeAttachmentsDir } from "../attachmentPaths.ts";
import * as ServerConfig from "../config.ts";
import { AttachmentToolkit } from "../mcp/toolkits/attachment/tools.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

/** What one agent tool call takes. */
const MAX_ATTACHMENTS = 8;
/** What models take as a picture, up to the image limit. Anything else goes as a file. */
const PICTURE = /^image\/(?:gif|jpeg|png|webp)$/u;
/** How long a retried call finds the uploads of its first try. The other side keeps them a day. */
const REMEMBER_MS = 12 * 60 * 60 * 1000;

const escaped = (text: string) => text.replaceAll(/[\\^$.*+?()[\]{}|]/gu, String.raw`\$&`);
const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

type PeerCall = Omit<
  Parameters<PeerMcpClient.PeerMcpClient["Service"]["call"]>[0],
  "tool" | "arguments" | "success"
>;
interface LocalFile {
  readonly name: string;
  readonly mimeType: string;
  readonly path: string;
}
interface Carried {
  readonly message: string | undefined;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

/**
 * Takes attachments of this environment along on a call to a linked one, through its ordinary
 * upload route and limits: those the call names, and files of this environment's attachments that
 * its message names by path, which is how a captain passes on what the user attached. That path
 * exists only here.
 */
export const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  /** A retry must send the same uploads, or the other side takes it for another message. */
  const remembered = new Map<string, { readonly at: number; readonly carried: Carried }>();
  const NAMED = new RegExp(
    `<(${escaped(attachmentsDir)}/[^>\\n]+)>|(${escaped(attachmentsDir)}/[^\\s"'\`<>()[\\]]*[^\\s"'\`<>()[\\].,;:!?])`,
    "gu",
  );

  const upload = Effect.fn("PeerAttachments.upload")(function* (call: PeerCall, file: LocalFile) {
    const info = yield* fs
      .stat(file.path)
      .pipe(Effect.mapError(() => refused(`The attachment ${file.name} could not be read.`)));
    const sizeBytes = Number(info.size);
    const isPicture =
      PICTURE.test(file.mimeType) && sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES;
    const described = {
      type: isPicture ? "image" : "file",
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes,
    } as const;
    const tool = AttachmentToolkit.tools.t3_attachment_prepare_upload;
    const prepared = yield* peers.call({
      ...call,
      tool: tool.name,
      arguments: { upload: described },
      success: tool.successSchema,
    });
    const { url } = yield* links
      .resolve(call.environmentId)
      .pipe(
        Effect.mapError(
          ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
        ),
      );
    const response = yield* httpClient
      .execute(
        HttpClientRequest.post(`${url}${prepared.relativeUrl}`).pipe(
          HttpClientRequest.setBody(
            HttpBody.stream(fs.stream(file.path), file.mimeType, described.sizeBytes),
          ),
        ),
      )
      .pipe(
        // The request error names the signed upload URL, so it is not passed on.
        Effect.mapError(() =>
          PeerMcpClient.PeerTransportFailure.from({ kind: "sessionNotStarted" }),
        ),
      );
    if (response.status !== 204) {
      const detail = (yield* response.text.pipe(Effect.orElseSucceed(() => ""))).trim();
      return yield* refused(
        `The linked environment refused the attachment ${file.name} (HTTP ${response.status}${detail === "" ? "" : `: ${detail.slice(0, 200)}`}). Nothing was started there.`,
      );
    }
    return { ...described, id: ChatAttachmentId.make(prepared.attachmentId) } as ChatAttachment;
  });

  /** One that waits for its first use, or that is the calling thread's own already. */
  const namedAttachment = Effect.fn("PeerAttachments.namedAttachment")(function* (
    attachment: ChatAttachment,
    callerId: ThreadId | undefined,
  ) {
    const segment = parseThreadSegmentFromAttachmentId(attachment.id);
    const isOwn =
      segment === PENDING_ATTACHMENT_THREAD_SEGMENT ||
      (callerId !== undefined && segment === toSafeThreadAttachmentSegment(callerId));
    const found = isOwn
      ? resolveAttachmentPathById({ attachmentsDir, attachmentId: attachment.id })
      : null;
    if (found === null || !("name" in attachment)) {
      return yield* refused(
        "Attachments must be pending uploads of this machine or already belong to this thread.",
      );
    }
    return { name: attachment.name, mimeType: attachment.mimeType, path: found };
  });

  /** A file of the attachments folder, or why it cannot go along. */
  const fileAt = Effect.fn("PeerAttachments.fileAt")(
    function* (named: string) {
      const real = yield* fs.realPath(named);
      const root = yield* fs.realPath(attachmentsDir);
      if (!real.startsWith(`${root}${path.sep}`)) {
        // The folder for large files may be a link to another drive.
        const large = yield* fs.realPath(largeAttachmentsDir(attachmentsDir));
        if (path.dirname(real) !== large) return undefined;
      }
      const info = yield* fs.stat(real);
      if (info.type !== "File") return undefined;
      const mimeType =
        hostPreviewMimeTypeFromExtension(path.extname(real))?.split(";")[0] ??
        "application/octet-stream";
      return Number(info.size) === 0
        ? { because: "it is empty" }
        : { file: { name: path.basename(real), mimeType, path: real } satisfies LocalFile };
    },
    Effect.orElseSucceed(() => undefined),
  );

  return Effect.fn("PeerAttachments.carry")(function* (
    call: PeerCall,
    input: {
      readonly message: string | undefined;
      readonly attachments: ReadonlyArray<ChatAttachment>;
      /** The call's retry key there. */
      readonly key: string | undefined;
      readonly callerId: ThreadId | undefined;
    },
  ) {
    const named = new Set(
      [...(input.message ?? "").matchAll(NAMED)].map(([, angled, plain]) => angled ?? plain ?? ""),
    );
    if (named.size === 0 && input.attachments.length === 0) {
      return { message: input.message, attachments: [] } satisfies Carried;
    }
    const now = yield* Clock.currentTimeMillis;
    for (const [key, { at }] of remembered) {
      if (now - at > REMEMBER_MS) remembered.delete(key);
    }
    const key = input.key === undefined ? undefined : `${call.environmentId} ${input.key}`;
    const before = key === undefined ? undefined : remembered.get(key);
    if (before !== undefined) return before.carried;

    const files = yield* Effect.forEach(input.attachments, (attachment) =>
      namedAttachment(attachment, input.callerId),
    );
    const words = new Map<string, string>();
    for (const one of named) {
      const found = yield* fileAt(one);
      if (found === undefined) continue;
      const because =
        "because" in found
          ? found.because
          : files.length >= MAX_ATTACHMENTS
            ? `only ${MAX_ATTACHMENTS} files can go along`
            : undefined;
      if (because === undefined && "file" in found) files.push(found.file);
      const name = path.basename(one);
      words.set(
        one,
        because === undefined
          ? `${name} (attached)`
          : `${name} (on another machine, not sent along: ${because})`,
      );
    }
    const attachments = yield* Effect.forEach(files, (file) => upload(call, file)).pipe(
      // However an upload was lost, the call it is for was not sent.
      Effect.mapError((failure) =>
        PeerMcpClient.didNotRunThere(failure)
          ? failure
          : PeerMcpClient.PeerTransportFailure.from({ kind: "sessionNotStarted" }),
      ),
    );
    const carried: Carried = {
      message: input.message?.replace(
        NAMED,
        (whole, angled: string | undefined, plain: string | undefined) =>
          words.get(angled ?? plain ?? "") ?? whole,
      ),
      attachments,
    };
    if (key !== undefined) remembered.set(key, { at: now, carried });
    return carried;
  });
});
