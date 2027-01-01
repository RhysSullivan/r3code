import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const ROOTS = String.raw`(?:~|\/(?:home|root|Users|tmp|private|srv|var\/(?:tmp|folders)|dev\/shm))\/`;
const PATHS = [
  // In quotes a name may hold spaces.
  new RegExp(String.raw`(["'\x60])(?<path>(?:${ROOTS}|[\w.@-]+\/)[^"'\x60\n]+)\1`, "gu"),
  new RegExp(String.raw`(?<![\w.~/-])(?<path>${ROOTS}[\w.@%+=,:-]+(?:\/[\w.@%+=,:-]+)*)`, "gu"),
  // From the project folder on, as in \`.rifts/app/fix\`.
  /(?<![\w.~/@:-])(?<path>[\w.@-]+(?:\/[\w.@%+=,:-]+)+)/gu,
];

/** The files and folders on a machine that a text may point at. */
const pathsIn = (text: string): ReadonlyArray<string> => [
  ...new Set(
    PATHS.flatMap((pattern) =>
      Array.from(text.matchAll(pattern), ({ groups }) =>
        groups!.path!.replace(/(?::\d+)*[.,:]*$/u, ""),
      ),
    ),
  ),
];

/**
 * The first path in a task's text that exists on this machine and cannot be on the other one:
 * nothing outside the main checkouts of the repositories that are on both is there, and work in
 * those that was never pushed, such as a `.rifts` copy, is not either.
 */
export const pathOnlyHere = Effect.fn("taskFits.pathOnlyHere")(function* (input: {
  readonly text: string;
  readonly home: string;
  /** The project folder here, and the repositories in it that are there too, as full paths. */
  readonly root: string;
  readonly onBoth: ReadonlyArray<string>;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
}) {
  const { fs, home, onBoth, path, root } = input;
  const real = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => undefined));
  const projectFolder = (yield* real(root)) ?? root;
  // A folder for scratch files, the project's folder and those above it hold work, but are none.
  const isEverywhere = (folder: string) =>
    /^(?:\/var|\/srv)?\/tmp$/u.test(folder) ||
    folder === projectFolder ||
    projectFolder.startsWith(`${folder}/`);
  const checkouts = yield* Effect.forEach(onBoth, real);
  for (const named of pathsIn(input.text)) {
    // A link counts as what it leads to, such as shared instructions kept in one of the repositories.
    const found = yield* real(
      named.startsWith("~") ? path.join(home, named.slice(1)) : path.resolve(root, named),
    );
    if (found === undefined || isEverywhere(found)) continue;
    const isThere = checkouts.some(
      (checkout) =>
        checkout !== undefined &&
        (found === checkout || found.startsWith(`${checkout}${path.sep}`)) &&
        !found.slice(checkout.length).split(path.sep).includes(".rifts"),
    );
    if (!isThere) return named;
  }
  return undefined;
});

export const FITS_SCHEMA = {
  type: "object",
  properties: { yes: { type: "boolean" }, why: { type: "string" } },
  required: ["yes", "why"],
  additionalProperties: false,
} as const;

export const decodeFitsAnswer = Schema.decodeUnknownEffect(
  Schema.Struct({ yes: Schema.Boolean, why: Schema.String }),
);

/** What the small model is asked about a task that would go to another machine unasked. */
export const fitsQuestion = (label: string, notes: string) =>
  `The data is the task that one agent gives to a new worker agent. Should the worker run on the machine "${label}"? Decide by the main work of the task, not by its single steps.

About that machine:
${notes}

Say yes if the worker can do the main work there and report: write and test code, read a repository, design something, research public sources, measure a program that can be started there. The agent that gave the task does the rest itself: it lands, merges and deploys, checks the result on the live system, reads and writes other chats, opens pull requests, watches CI and tells the user. So it is NO reason for a no that the task asks for such a step at the end, tells the worker to read a thread or search messages first, quotes what happened on a live system, or names a host, a file or a repository path along the way.
Say no if the main work itself happens on something that machine cannot reach: finding out what is wrong on a running server, changing or measuring a certain computer, looking through production data, mail or purchases, sending something, coordinating other agents, or work in a repository or folder it does not have. That machine has only what was pushed: a task about changes that exist only in a checkout here, such as an uncommitted or staged diff, a rift, a shared checkout or a branch or commit that was not pushed, is a no, also if it only reads them.
In "why", say in at most 10 words what the main work is and where it happens.`;
