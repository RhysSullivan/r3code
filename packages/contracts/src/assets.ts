import * as Schema from "effect/Schema";

import {
  NonBlankString,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "./chatAttachment.ts";
import { ProjectFaviconPath } from "./project.ts";
import { ToolActivityNativeAppReference } from "./providerRuntime.ts";
import { EnvironmentThemeId } from "./server.ts";
import { TopicProjectSlug } from "./topicProjectSlug.ts";

const ASSET_PATH_MAX_LENGTH = 4096;
// Real file names and directories can begin or end with spaces; trimming resolves a different entry.
const AssetFilePath = Schema.NonEmptyString.check(Schema.isMaxLength(ASSET_PATH_MAX_LENGTH));
const AssetWorkspacePath = NonBlankString.check(Schema.isMaxLength(ASSET_PATH_MAX_LENGTH));

/**
 * The wire tag of a source control host's credentialed media. It names GitHub because GitHub had
 * it first, and servers and clients of different releases must keep understanding each other.
 */
export const SOURCE_CONTROL_MEDIA_ASSET = "github-media" as const;

export const NativeAppIconReference = Schema.Union([
  ToolActivityNativeAppReference,
  Schema.TaggedStruct("app-path", {
    path: AssetWorkspacePath,
  }),
]);
export type NativeAppIconReference = typeof NativeAppIconReference.Type;

export const AssetResource = Schema.Union([
  Schema.TaggedStruct("workspace-file", {
    threadId: ThreadId,
    path: AssetFilePath,
  }),
  Schema.TaggedStruct("media-file", {
    threadId: ThreadId,
    path: AssetFilePath,
    disposition: Schema.optionalKey(Schema.Literal("attachment")),
    // Written relative to the thread's workspace, so only that host's file is meant.
    hostOnly: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.TaggedStruct("draft-workspace-file", {
    cwd: AssetWorkspacePath,
    path: AssetFilePath,
    disposition: Schema.optionalKey(Schema.Literal("attachment")),
  }),
  Schema.TaggedStruct("attachment", {
    attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    fileName: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
    mimeType: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    /** Defaults to download; viewers may request inline after checking the type is safe. */
    disposition: Schema.optionalKey(Schema.Literals(["inline", "attachment"])),
    /** For a chat: a picture over the image limit comes as its smaller copy, where the server has one. */
    scaled: Schema.optionalKey(Schema.Literal(true)),
    renderIntent: Schema.optionalKey(Schema.Literal("mcp-app")),
    mcpAppDocumentId: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
  }),
  Schema.TaggedStruct("tool-output-image", {
    threadId: ThreadId,
    itemId: TurnItemId,
    index: NonNegativeInt,
  }),
  Schema.TaggedStruct("project-favicon", {
    cwd: AssetWorkspacePath,
    // Cache-key hint only; the project projection supplies the authoritative path.
    path: Schema.optional(ProjectFaviconPath),
  }),
  Schema.TaggedStruct("native-app-icon", {
    app: NativeAppIconReference,
  }),
  Schema.TaggedStruct("topic-project-icon", {
    slug: TopicProjectSlug,
    /** Tells one image from the next, so that a new one is never taken from a cache. */
    revision: Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/)),
  }),
  // Media a change request body points at on its host. A private repository serves these only
  // to a request that carries a credential, which the client has none of, so the server fetches
  // them with the credential the host's driver holds for the repository at `cwd`. `repository`
  // names the change request's repository, which can differ from the checkout at `cwd`.
  Schema.TaggedStruct("environment-theme-background", {
    themeId: EnvironmentThemeId,
  }),
  Schema.TaggedStruct(SOURCE_CONTROL_MEDIA_ASSET, {
    cwd: AssetWorkspacePath,
    url: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    repository: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  }),
]);
export type AssetResource = typeof AssetResource.Type;

export const AssetCreateUrlInput = Schema.Struct({
  resource: AssetResource,
});
export type AssetCreateUrlInput = typeof AssetCreateUrlInput.Type;

export const AssetImageDimensions = Schema.Struct({
  width: NonNegativeInt.check(Schema.isGreaterThanOrEqualTo(1)),
  height: NonNegativeInt.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type AssetImageDimensions = typeof AssetImageDimensions.Type;

export const AssetCreateUrlResult = Schema.Struct({
  // The signed token carries the workspace root and path, base64-encoded.
  relativeUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(16_384),
    Schema.isPattern(/^\/api\/assets\/(?!\.{1,2}\/)[\w.-]+\/(?!(?:\.|%2[eE]){1,2}$)[^/\\?#\s]+$/u),
  ),
  expiresAt: Schema.Number,
  sourcePath: Schema.optional(AssetWorkspacePath),
  imageDimensions: Schema.optional(AssetImageDimensions),
  /** Changes only when the file's contents or identity change, unlike `relativeUrl`, which is re-signed on every mint. */
  fileRevision: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  mcpAppDocumentProof: Schema.optionalKey(TrimmedNonEmptyString),
});
export type AssetCreateUrlResult = typeof AssetCreateUrlResult.Type;

export const ATTACHMENT_UPLOAD_URL_TTL_MS = 10 * 60_000;

const ImageAttachmentCreateUploadUrlInput = Schema.Struct({
  type: Schema.optionalKey(Schema.Literal("image")),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: Schema.Literals(PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES),
  sizeBytes: NonNegativeInt.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES),
  ),
});

const fileAttachmentCreateUploadUrlFields = {
  type: Schema.Literal("file"),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  sizeBytes: NonNegativeInt.check(Schema.isGreaterThanOrEqualTo(1)),
};

export const AttachmentCreateUploadUrlInput = Schema.Union([
  ImageAttachmentCreateUploadUrlInput,
  Schema.Struct({
    ...fileAttachmentCreateUploadUrlFields,
    /**
     * The client's own lasting name for this file. The same key, session, name and size get the
     * same upload again, with what already arrived, so the file goes up in pieces and goes on
     * after a break. Only for a server that advertises `resumable`.
     */
    resumeKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  }),
]);
export const AgentAttachmentCreateUploadUrlInput = Schema.Union([
  ImageAttachmentCreateUploadUrlInput,
  Schema.Struct(fileAttachmentCreateUploadUrlFields),
]);
export type AttachmentCreateUploadUrlInput = typeof AttachmentCreateUploadUrlInput.Type;

export const AttachmentCreateUploadUrlResult = Schema.Struct({
  attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  relativeUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(4096),
    Schema.isPattern(/^\/api\/attachments\/upload\/(?!\.{1,2}$)[\w.-]+$/u),
  ),
  expiresAt: Schema.Number,
});
/** The query parameter that says where in the file a piece begins. */
export const ATTACHMENT_UPLOAD_OFFSET_PARAM = "offset";
export const AttachmentCreateClientUploadUrlResult = Schema.Struct({
  ...AttachmentCreateUploadUrlResult.fields,
  /** What of a resumable upload is stored; the next piece starts here. All of it: nothing is left to send. */
  receivedBytes: Schema.optionalKey(NonNegativeInt),
});
export type AttachmentCreateClientUploadUrlResult =
  typeof AttachmentCreateClientUploadUrlResult.Type;
export type AttachmentCreateUploadUrlResult = typeof AttachmentCreateUploadUrlResult.Type;

export const AttachmentDeleteInput = Schema.Struct({
  attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type AttachmentDeleteInput = typeof AttachmentDeleteInput.Type;

export class AttachmentUploadSigningKeyError extends Schema.TaggedError<AttachmentUploadSigningKeyError>()(
  "AttachmentUploadSigningKeyError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to load the attachment upload signing key.";
  }
}

const gigabytes = (bytes: number) => (bytes / 1_000_000_000).toFixed(1);

/** The server's drive has no room for the file. Sent only to clients that upload in pieces. */
export class AttachmentStorageFullError extends Schema.TaggedError<AttachmentStorageFullError>()(
  "AttachmentStorageFullError",
  {
    neededBytes: NonNegativeInt,
    /** What attachments may still take, after the reserve and the uploads under way. */
    availableBytes: NonNegativeInt,
  },
) {
  override get message(): string {
    return `Not enough space on the server: this file still needs ${gigabytes(this.neededBytes)} GB, and ${gigabytes(this.availableBytes)} GB is free for attachments.`;
  }
}

/** The folder for large attachments is missing, so its drive is probably not there. */
export class AttachmentStorageUnavailableError extends Schema.TaggedError<AttachmentStorageUnavailableError>()(
  "AttachmentStorageUnavailableError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The server's drive for large files is not available right now.";
  }
}

export class AssetWorkspaceContextNotFoundError extends Schema.TaggedError<AssetWorkspaceContextNotFoundError>()(
  "AssetWorkspaceContextNotFoundError",
  {
    resource: AssetResource,
  },
) {
  override get message(): string {
    return "Workspace context was not found.";
  }
}

export class AssetWorkspaceContextResolutionError extends Schema.TaggedError<AssetWorkspaceContextResolutionError>()(
  "AssetWorkspaceContextResolutionError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to resolve workspace context.";
  }
}

export class AssetWorkspaceRootNormalizationError extends Schema.TaggedError<AssetWorkspaceRootNormalizationError>()(
  "AssetWorkspaceRootNormalizationError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to normalize the workspace root.";
  }
}

export class AssetWorkspacePathValidationError extends Schema.TaggedError<AssetWorkspacePathValidationError>()(
  "AssetWorkspacePathValidationError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Workspace file path must be relative to the project root.";
  }
}

export class AssetPreviewTypeValidationError extends Schema.TaggedError<AssetPreviewTypeValidationError>()(
  "AssetPreviewTypeValidationError",
  {
    resource: AssetResource,
  },
) {
  override get message(): string {
    return this.resource._tag === "media-file" || this.resource._tag === "draft-workspace-file"
      ? "Only images, videos, audio, HTML, and PDF files can be previewed."
      : "Only browser documents and images can be previewed.";
  }
}

export class AssetWorkspaceAssetInspectionError extends Schema.TaggedError<AssetWorkspaceAssetInspectionError>()(
  "AssetWorkspaceAssetInspectionError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.resource._tag === "media-file"
      ? "Failed to inspect the media file."
      : "Failed to inspect the workspace asset.";
  }
}

export class AssetWorkspaceAssetNotFoundError extends Schema.TaggedError<AssetWorkspaceAssetNotFoundError>()(
  "AssetWorkspaceAssetNotFoundError",
  {
    resource: AssetResource,
    // Absolute path after home/workspace resolution; absent on older servers.
    checkedPath: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    return this.resource._tag === "media-file"
      ? "Media file was not found."
      : this.resource._tag === "tool-output-image"
        ? "Tool output image was not found."
        : "Workspace asset was not found.";
  }
}

export class AssetWorkspaceResolutionError extends Schema.TaggedError<AssetWorkspaceResolutionError>()(
  "AssetWorkspaceResolutionError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to resolve workspace.";
  }
}

export class AssetAttachmentNotFoundError extends Schema.TaggedError<AssetAttachmentNotFoundError>()(
  "AssetAttachmentNotFoundError",
  {
    resource: AssetResource,
  },
) {
  override get message(): string {
    return "Attachment was not found.";
  }
}

export class AssetProjectFaviconResolutionError extends Schema.TaggedError<AssetProjectFaviconResolutionError>()(
  "AssetProjectFaviconResolutionError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to resolve project favicon.";
  }
}

export class AssetProjectFaviconInspectionError extends Schema.TaggedError<AssetProjectFaviconInspectionError>()(
  "AssetProjectFaviconInspectionError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to inspect the project favicon.";
  }
}

export class AssetProjectFaviconNotFoundError extends Schema.TaggedError<AssetProjectFaviconNotFoundError>()(
  "AssetProjectFaviconNotFoundError",
  {
    resource: AssetResource,
  },
) {
  override get message(): string {
    return "Project favicon was not found.";
  }
}

export class AssetSigningKeyLoadError extends Schema.TaggedError<AssetSigningKeyLoadError>()(
  "AssetSigningKeyLoadError",
  {
    resource: AssetResource,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to load the asset signing key.";
  }
}

// The tag predates the rename and stays: clients on either side of an update decode it.
export class AssetSourceControlMediaUrlValidationError extends Schema.TaggedError<AssetSourceControlMediaUrlValidationError>()(
  "AssetGitHubMediaUrlValidationError",
  {},
) {
  override get message(): string {
    return "Only media a source control host keeps behind a credential can be fetched with one.";
  }
}

export const AssetAccessError = Schema.Union([
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  AssetWorkspaceRootNormalizationError,
  AssetWorkspacePathValidationError,
  AssetPreviewTypeValidationError,
  AssetWorkspaceAssetInspectionError,
  AssetWorkspaceAssetNotFoundError,
  AssetWorkspaceResolutionError,
  AssetAttachmentNotFoundError,
  AssetProjectFaviconResolutionError,
  AssetProjectFaviconInspectionError,
  AssetProjectFaviconNotFoundError,
  AssetSourceControlMediaUrlValidationError,
  AssetSigningKeyLoadError,
]);
export type AssetAccessError = typeof AssetAccessError.Type;
