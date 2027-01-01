// oxlint-disable effecttsgo/node-builtin-import -- pure synchronous path containment helpers with no Effect context to yield Path from
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Bump only the formats whose extracted text changed. The original .txt sidecar has no version suffix.
const TEXT_VERSIONS = new Map([
  [".docx", 38],
  [".pptx", 31],
  [".xlsx", 10],
]);

// Agents read these formats themselves. Extracts from earlier releases still go with their attachment.
const RETIRED_TEXT_VERSIONS = new Map([
  [".epub", 27],
  [".ipynb", 12],
  [".odp", 13],
  [".ods", 8],
  [".odt", 25],
  [".rtf", 21],
]);

export function hasVersionedText(extension: string) {
  return TEXT_VERSIONS.has(extension);
}

function textCache(path: string) {
  const extension = NodePath.extname(path).toLowerCase();
  const version = TEXT_VERSIONS.get(extension) ?? RETIRED_TEXT_VERSIONS.get(extension);
  return version === undefined
    ? undefined
    : { base: path.slice(0, -extension.length) + extension, version };
}

export function extractedTextPath(path: string) {
  const cache = textCache(path);
  return cache ? `${cache.base}-v${cache.version}.txt` : `${path}.txt`;
}

export function attachmentStoragePaths(path: string) {
  const paths = [path];
  const cache = textCache(path);
  if (cache) {
    for (let v = cache.version; v >= 2; v--) paths.push(`${cache.base}-v${v}.txt`);
  }
  paths.push(`${path}.txt`);
  return paths;
}

/**
 * Files past the usual cap live here, below the attachments, so that an operator can link the
 * folder to a roomier drive than the database's. Nothing falls back to the parent folder: when the
 * link leads nowhere, large uploads are refused.
 */
export function largeAttachmentsDir(attachmentsDir: string): string {
  return NodePath.join(attachmentsDir, "large");
}

/** Large files that have not arrived in full. Backups commonly skip folders of this name. */
export function largeAttachmentPiecesDir(attachmentsDir: string): string {
  return NodePath.join(largeAttachmentsDir(attachmentsDir), ".cache");
}

/** The folders an agent reads attachments from, as real ones: its sandbox may follow a link. */
export function attachmentRoots(attachmentsDir: string): ReadonlyArray<string> {
  let large: string;
  try {
    large = NodeFS.realpathSync(largeAttachmentsDir(attachmentsDir));
  } catch {
    return [attachmentsDir];
  }
  return NodePath.dirname(large) === NodeFS.realpathSync(attachmentsDir)
    ? [attachmentsDir]
    : [attachmentsDir, large];
}

export function normalizeAttachmentRelativePath(rawRelativePath: string): string | null {
  const normalized = NodePath.normalize(rawRelativePath).replace(/^[/\\]+/, "");
  if (normalized.length === 0 || normalized.startsWith("..") || normalized.includes("\0")) {
    return null;
  }
  return normalized.replace(/\\/g, "/");
}

export function resolveAttachmentRelativePath(input: {
  readonly attachmentsDir: string;
  readonly relativePath: string;
}): string | null {
  const normalizedRelativePath = normalizeAttachmentRelativePath(input.relativePath);
  if (!normalizedRelativePath) {
    return null;
  }

  const attachmentsRoot = NodePath.resolve(input.attachmentsDir);
  const filePath = NodePath.resolve(NodePath.join(attachmentsRoot, normalizedRelativePath));
  if (!filePath.startsWith(`${attachmentsRoot}${NodePath.sep}`)) {
    return null;
  }
  return filePath;
}
