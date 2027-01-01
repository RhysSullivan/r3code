import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const MB = 1024 * 1024;
const LIMITS = { image: 15 * MB, clip: 50 * MB } as const;
/** What one project keeps. The oldest files go first past it. */
const TOTAL_BYTES = 1024 * MB;
const FOLDER = "media";

const KINDS: Readonly<Record<string, keyof typeof LIMITS>> = {
  ".avif": "image",
  ".gif": "image",
  ".jpeg": "image",
  ".jpg": "image",
  ".png": "image",
  ".webp": "image",
  ".m4v": "clip",
  ".mov": "clip",
  ".mp4": "clip",
  ".webm": "clip",
};

// `![alt](/path)`, `![alt](</path with spaces> "title")`, and `src="/path"` in HTML.
const LOCAL_MEDIA = /(!\[[^\]\n]*\]\()(?:<(\/[^>\n]+)>|(\/[^\s)]+))|(\ssrc=")(\/[^"\n]+)(?=")/g;

class WorkDoneMediaError extends Schema.TaggedError<WorkDoneMediaError>()("WorkDoneMediaError", {
  message: Schema.String,
}) {}

/**
 * Copies the pictures and clips a message shows into the project's folder and points the message
 * there. The worktrees they were made in are removed once the work is done, and it still has to
 * show then.
 */
export const keepMedia = Effect.fn("WorkDoneMedia.keep")(function* (
  text: string,
  projectDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const folder = path.join(projectDirectory, FOLDER);
  const kept = new Map<string, string>();
  for (const match of text.matchAll(LOCAL_MEDIA)) {
    const source = match[2] ?? match[3] ?? match[5];
    if (source === undefined || kept.has(source)) continue;
    const extension = path.extname(source).toLowerCase();
    const kind = KINDS[extension];
    if (kind === undefined || source.startsWith(`${folder}${path.sep}`)) continue;
    const info = yield* fs.stat(source).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File") {
      return yield* new WorkDoneMediaError({
        message: `There is no file at ${source} on this machine. If a thread on another machine made it, the file is there: have that thread copy it to this machine, then send the path it has here.`,
      });
    }
    if (Number(info.value.size) > LIMITS[kind]) {
      return yield* new WorkDoneMediaError({
        message: `${source} is over ${LIMITS[kind] / MB} MB. Have a thread make it smaller: a screenshot at 2x, or a muted clip of a few seconds.`,
      });
    }
    const bytes = yield* fs.readFile(source);
    const hash = (yield* digest.digestHex(Digest.sha256, bytes)).slice(0, 16);
    const name = path
      .basename(source, path.extname(source))
      .replace(/[^\w.-]+/gu, "-")
      .slice(0, 60);
    const target = path.join(folder, `${hash}-${name}${extension}`);
    yield* fs.makeDirectory(folder, { recursive: true });
    if (!(yield* fs.exists(target))) yield* fs.writeFile(target, bytes);
    kept.set(source, target);
  }
  if (kept.size === 0) return text;
  yield* dropOldest(folder, new Set(kept.values())).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not make room for a project's media", { folder, cause }),
    ),
  );
  return text.replace(
    LOCAL_MEDIA,
    (whole, image: string | undefined, quoted, plain, html: string | undefined, src) => {
      const target = kept.get(quoted ?? plain ?? src);
      if (target === undefined) return whole;
      return image === undefined ? `${html}${target}` : `${image}<${target}>`;
    },
  );
});

const dropOldest = Effect.fn("WorkDoneMedia.dropOldest")(function* (
  folder: string,
  keep: ReadonlySet<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* Effect.forEach(yield* fs.readDirectory(folder), (name) => {
    const file = path.join(folder, name);
    return Effect.map(fs.stat(file), (info) => ({
      file,
      size: Number(info.size),
      at: Option.match(info.mtime, { onNone: () => 0, onSome: (mtime) => mtime.getTime() }),
    }));
  });
  let total = files.reduce((sum, { size }) => sum + size, 0);
  for (const { file, size } of files.toSorted((left, right) => left.at - right.at)) {
    if (total <= TOTAL_BYTES) return;
    if (keep.has(file)) continue;
    yield* fs.remove(file, { force: true });
    total -= size;
  }
});
