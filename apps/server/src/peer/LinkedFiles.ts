// oxlint-disable effecttsgo/node-builtin-import -- the hash is taken while a file of any size streams to disk.
import * as NodeCrypto from "node:crypto";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { PEER_LINK_THREAD_FILE_ROUTE } from "@t3tools/contracts/peerLink";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { withRoomForCopy } from "../assets/AttachmentUpload.ts";
import { largeAttachmentPiecesDir } from "../attachmentPaths.ts";
import * as ServerConfig from "../config.ts";
import * as PeerLinks from "./PeerLinks.ts";

const MB = 1024 * 1024;
/** How many files one text can bring over. Their size is up to the drive and the deadline. */
const MAX_FILES = 60;
/**
 * What this environment keeps in each folder. The oldest files go first past it, but never those of
 * the text that just came. How much the drive itself must keep free is up to `withRoomForCopy`.
 */
const MAX_KEPT_BYTES = 5 * 1024 * MB;
const MAX_KEPT_LARGE_BYTES = 50 * 1024 * MB;
const ABANDONED_AFTER = Duration.hours(1);
/** Under the attachments, which agents may read without asking. */
const FOLDER = "linked-files";
/** A link that drops while files come over gets this long to return before the text goes without them. */
const RETRY = Schedule.max([Schedule.exponential("1 second"), Schedule.recurs(4)]);
/** Whoever waits for the text gets it by then, whatever became of its files. */
const DEADLINE = Duration.minutes(2);
const AT_ONCE = 4;

/** Code is quoted as it was written, so what looks like a link in it is none. */
const splitFences = (text: string) => {
  const pieces: Array<{ readonly text: string; readonly isCode: boolean }> = [];
  let open: string | undefined;
  let lines: Array<string> = [];
  const end = (isCode: boolean) => {
    if (lines.length > 0) pieces.push({ text: lines.join("\n"), isCode });
    lines = [];
  };
  for (const line of text.split("\n")) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (open === undefined && fence !== null) {
      end(false);
      open = fence[1]!;
      lines.push(line);
    } else {
      lines.push(line);
      if (open !== undefined && fence?.[1]?.startsWith(open) && fence[2]!.trim() === "") {
        end(true);
        open = undefined;
      }
    }
  }
  end(open !== undefined);
  return pieces;
};

/**
 * What names a file: `[label](target "title")`, also with `!`; `src="…"` and `href="…"`; and the
 * bare absolute path of something to look at, which agents write as often as a link.
 */
const NAMED = new RegExp(
  [
    String.raw`(?<bang>!?)\[(?<label>(?:[^\]\n\\]|\\.)*)\]\((?:<(?<angled>[^>\n]+)>|(?<plain>[^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*))(?<title>\s+"[^"\n]*")?\)`,
    String.raw`(?<=\s(?:src|href)=")(?<html>[^"\n]+)(?=")`,
    String.raw`(?<![\w./~:-])(?<bare>\/(?:[^\s"'\x60<>()[\]*|:/]+\/)+[^\s"'\x60<>()[\]*|:/]+\.(?:avif|gif|jpe?g|png|webp|svg|m4v|mov|mp4|webm|pdf|html?))(?![\w/])`,
  ].join("|"),
  "giu",
);
/** Where in a file a link points: `:12`, `:12:3`, `:12-20`, `#L12` or `#heading`. */
const POSITION = /(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#[^/]*)$/u;

/** A link's target when it names a file, as its path and what follows it. */
const fileTarget = (target: string) => {
  const isUrl = target.toLowerCase().startsWith("file://");
  let path = isUrl ? target.slice("file://".length) : target;
  if (!isUrl && /^(?:[a-z][a-z\d+.-]*:|\/\/|[#?])/iu.test(path) && !/^[^/:]+\.\w+:\d/u.test(path)) {
    return undefined;
  }
  const position = POSITION.exec(path)?.[0] ?? "";
  path = path.slice(0, path.length - position.length);
  try {
    path = decodeURIComponent(path);
  } catch {
    // A literal `%` in the name.
  }
  return path === "" || path.endsWith("/") ? undefined : { path, position };
};

/** Why a file stayed where it is, in words that go into the text. */
class LinkedFileMissing extends Schema.TaggedError<LinkedFileMissing>()("LinkedFileMissing", {
  message: Schema.String,
  /** The link can come back, so it is worth another try. */
  isLost: Schema.Boolean,
  isAbsent: Schema.Boolean.pipe(Schema.withConstructorDefault(Effect.succeed(false))),
}) {}

/**
 * Files on a linked environment that a text from one of its threads names. They are copied here,
 * and the text then names the copies: whoever reads it here, a user's app or an agent, has no way
 * to the other machine. What cannot be copied is said in the text instead of a link to nothing.
 */
export class LinkedFiles extends Context.Service<
  LinkedFiles,
  {
    readonly bring: (
      from: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
      text: string,
      /** 2 minutes unless an agent waits for the answer. */
      within?: Duration.Input,
    ) => Effect.Effect<string>;
  }
>()("t3/peer/LinkedFiles") {}

const make = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const folder = path.join(attachmentsDir, FOLDER);
  // Copies that can be fetched again, so they lie where backups skip them.
  const largeFolder = path.join(largeAttachmentPiecesDir(attachmentsDir), FOLDER);

  const fetchFile = Effect.fn("LinkedFiles.fetchFile")(function* (
    from: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
    named: string,
  ) {
    const { url, token, capabilities } = yield* links.resolve(from.environmentId).pipe(
      Effect.mapError(
        (error) =>
          new LinkedFileMissing({
            message: "its machine did not answer",
            isLost: error.reason === "unreachable",
          }),
      ),
    );
    if (capabilities.linkThreadFiles !== true) {
      return yield* new LinkedFileMissing({
        message: "the T3 Code there is too old to send files",
        isLost: false,
      });
    }
    const lost = () => new LinkedFileMissing({ message: "the connection was lost", isLost: true });
    const query = new URLSearchParams({ thread: from.threadId, path: named });
    const response = yield* HttpClient.withScope(httpClient)
      .execute(
        HttpClientRequest.get(`${url}${PEER_LINK_THREAD_FILE_ROUTE}?${query}`).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
        ),
      )
      .pipe(Effect.timeout(PeerLinks.probeTimeout(url)), Effect.mapError(lost));
    if (response.status !== 200) {
      return yield* new LinkedFileMissing({
        message:
          response.status === 404
            ? "there is no such file"
            : response.status === 403
              ? "it may not be read from here"
              : `its machine answered HTTP ${response.status}`,
        isLost: response.status >= 500,
        isAbsent: response.status === 404,
      });
    }
    const size = Number(response.headers["content-length"] ?? Number.NaN);
    const isLarge = size > PROVIDER_SEND_TURN_MAX_FILE_BYTES;
    const store = isLarge ? largeFolder : folder;
    // Its name stays as it is: links and agents show it.
    const name = path.basename(named);
    const receive = Effect.gen(function* () {
      yield* fs.makeDirectory(store, { recursive: true });
      const pending = path.join(store, `${NodeCrypto.randomUUID()}.part`);
      const hash = NodeCrypto.createHash("sha256");
      let received = 0;
      return yield* Effect.gen(function* () {
        const file = yield* fs.open(pending, { flag: "wx" });
        yield* response.stream.pipe(
          Stream.timeout(Duration.seconds(30)),
          Stream.mapError(lost),
          Stream.takeWhile(() => received <= (isLarge ? size : PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
          Stream.runForEach((chunk) => {
            hash.update(chunk);
            received += chunk.byteLength;
            return file.writeAll(chunk);
          }),
        );
        // A stream that goes quiet ends early, and half a picture is worse than none.
        if (!Number.isNaN(size) && received !== size) return yield* lost();
        if (!isLarge && received > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          return yield* new LinkedFileMissing({
            message: "its machine did not say how large it is",
            isLost: false,
          });
        }
        const directory = path.join(store, hash.digest("hex").slice(0, 16));
        const target = path.join(directory, name);
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.rename(pending, target);
        return target;
      }).pipe(
        Effect.scoped,
        Effect.ensuring(fs.remove(pending, { force: true }).pipe(Effect.ignore)),
      );
    }).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.logWarning("Could not keep a linked thread's file", { cause }).pipe(
            Effect.andThen(
              new LinkedFileMissing({ message: "it could not be saved here", isLost: false }),
            ),
          ),
      }),
    );
    if (!isLarge) return yield* receive;
    const received = yield* withRoomForCopy(attachmentsDir, NodeCrypto.randomUUID(), size, receive);
    return yield* Option.match(received, {
      onNone: () =>
        new LinkedFileMissing({
          message: `there is no room here for its ${Math.ceil(size / MB)} MB`,
          isLost: false,
        }),
      onSome: Effect.succeed,
    });
  }, Effect.scoped);

  const dropOldest = Effect.fn("LinkedFiles.dropOldest")(function* (
    folder: string,
    maxBytes: number,
    kept: ReadonlySet<string>,
  ) {
    if (!(yield* fs.exists(folder))) return;
    const [parts, names] = Arr.partition(yield* fs.readDirectory(folder), (name) =>
      name.endsWith(".part") ? Result.fail(name) : Result.succeed(name),
    );
    const now = yield* Clock.currentTimeMillis;
    // What a stopped server left half received.
    yield* Effect.forEach(parts, (name) =>
      Effect.gen(function* () {
        const { mtime } = yield* fs.stat(path.join(folder, name));
        if (
          Option.isSome(mtime) &&
          now - mtime.value.getTime() > Duration.toMillis(ABANDONED_AFTER)
        )
          yield* fs.remove(path.join(folder, name), { force: true });
      }).pipe(Effect.ignore),
    );
    const directories = yield* Effect.forEach(names, (name) =>
      Effect.gen(function* () {
        const directory = path.join(folder, name);
        const files = yield* Effect.forEach(yield* fs.readDirectory(directory), (file) =>
          fs.stat(path.join(directory, file)),
        );
        return {
          directory,
          size: files.reduce((sum, { size }) => sum + Number(size), 0),
          at: Math.max(
            0,
            ...files.map(({ mtime }) =>
              Option.match(mtime, { onNone: () => 0, onSome: (at) => at.getTime() }),
            ),
          ),
        };
      }),
    );
    let total = directories.reduce((sum, { size }) => sum + size, 0);
    for (const { directory, size } of directories.toSorted((left, right) => left.at - right.at)) {
      if (total <= maxBytes) return;
      if (kept.has(directory)) continue;
      yield* fs.remove(directory, { recursive: true, force: true });
      total -= size;
    }
  });

  const bring: LinkedFiles["Service"]["bring"] = Effect.fn("LinkedFiles.bring")(
    function* (from, text, within = DEADLINE) {
      const pieces = splitFences(text);
      const matches = pieces.flatMap((piece) =>
        piece.isCode ? [] : [...piece.text.matchAll(NAMED)],
      );
      const paths = new Map<string, "link" | "html" | "bare">();
      for (const { groups = {} } of matches) {
        const target = groups.bare ?? groups.angled ?? groups.plain ?? groups.html;
        const file = target === undefined ? undefined : fileTarget(target);
        if (file === undefined) continue;
        const how =
          groups.html !== undefined ? "html" : groups.bare !== undefined ? "bare" : "link";
        // Said once is enough, where the text has room for it.
        if (!paths.has(file.path) || how === "link") paths.set(file.path, how);
      }
      if (paths.size === 0) return text;

      const link = yield* links.get(from.environmentId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      const label = link?.label ?? "another machine";
      const brought = new Map<
        string,
        { readonly target: string } | { readonly because: string; readonly isAbsent: boolean }
      >();
      const missing = (because: string, isAbsent = false) => ({ because, isAbsent });
      let lost: string | undefined;
      yield* Effect.forEach(
        [...paths.keys()].entries(),
        Effect.fnUntraced(function* ([index, named]) {
          if (index >= MAX_FILES) {
            brought.set(named, missing(`only the first ${MAX_FILES} files are copied`));
            return;
          }
          // One long wait for a link that is down is enough for all of them.
          if (lost !== undefined) {
            brought.set(named, missing(lost));
            return;
          }
          const result = yield* fetchFile(from, named).pipe(
            Effect.retry({ schedule: RETRY, while: ({ isLost }) => isLost }),
            Effect.match({
              onSuccess: (target) => ({ target }),
              onFailure: ({ message, isAbsent, isLost }) => {
                if (isLost) lost = message;
                return missing(message, isAbsent);
              },
            }),
          );
          brought.set(named, result);
        }),
        { concurrency: AT_ONCE, discard: true },
      ).pipe(Effect.timeoutOption(within));
      for (const named of paths.keys()) {
        if (!brought.has(named)) brought.set(named, missing("it took too long"));
      }
      const kept = new Set(
        [...brought.values()].flatMap((file) =>
          "target" in file ? [path.dirname(file.target)] : [],
        ),
      );
      if (kept.size > 0) {
        yield* Effect.all(
          [
            dropOldest(folder, MAX_KEPT_BYTES, kept),
            dropOldest(largeFolder, MAX_KEPT_LARGE_BYTES, kept),
          ],
          { discard: true },
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not make room for files of linked environments", { cause }),
          ),
        );
      }
      const pointed = pieces.map((piece) =>
        piece.isCode
          ? piece.text
          : piece.text.replace(NAMED, (whole: string, ...rest: ReadonlyArray<unknown>) => {
              const groups = rest.at(-1) as Record<string, string | undefined>;
              const target = groups.bare ?? groups.angled ?? groups.plain ?? groups.html;
              const file = target === undefined ? undefined : fileTarget(target);
              const copy = file && brought.get(file.path);
              if (file === undefined || copy === undefined) return whole;
              if ("target" in copy) {
                const here = `${copy.target}${file.position}`;
                return groups.bare !== undefined || groups.html !== undefined
                  ? here
                  : `${groups.bang}[${groups.label}](${/[\s()]/u.test(here) ? `<${here}>` : here}${groups.title ?? ""})`;
              }
              // Where words cannot replace it, the note below says so.
              if (groups.bare !== undefined || groups.html !== undefined) return whole;
              // Without code marks, which the apps would turn into a link to nothing.
              return `${groups.label || path.basename(file.path)} (${file.path}${file.position} on ${label}, not copied here: ${copy.because})`;
            }),
      );
      const unsaid = [...paths].flatMap(([named, how]) => {
        const file = brought.get(named);
        if (file === undefined || "target" in file || how === "link") return [];
        // A bare path can name something that was never a file.
        return how === "bare" && file.isAbsent ? [] : [`${named} (${file.because})`];
      });
      const notes = [
        ...(kept.size === 0
          ? []
          : [`the files this names are on ${label}. The paths above are copies made here.`]),
        ...(unsaid.length === 0 ? [] : [`not copied here from ${label}: ${unsaid.join(", ")}.`]),
      ];
      return [
        pointed.join("\n"),
        ...(notes.length === 0 ? [] : [`[T3 Code: ${notes.join(" Also ")}]`]),
      ].join("\n\n");
    },
    (effect, _from, text) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not bring over the files a linked thread named", { cause }).pipe(
            Effect.as(
              `${text}\n\n[T3 Code: the files this names are on another machine and could not be copied here.]`,
            ),
          ),
        ),
      ),
  );

  return LinkedFiles.of({ bring });
});

export const layer = Layer.effect(LinkedFiles, make);
