const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/**
 * Whether a task's text is about the repository at `path`, relative to the project folder `root`.
 * A name with a dash or a digit speaks for itself. A plain word, such as "bridge", counts only
 * beside the word "repo" or with the project folder, and as code or as a path it may just as well
 * be a folder of another repository.
 */
const names = (text: string, root: string, path: string): "surely" | "maybe" | undefined => {
  const name = path.split("/").at(-1) ?? path;
  const folder = escaped(root.split("/").findLast(Boolean) ?? "");
  const repository = escaped(name);
  const found = (pattern: string) =>
    new RegExp(String.raw`(?<![\w.-])(?:${pattern})(?![\w-]|\.\w)`, "iu").test(text);
  const plain = !/[-_.\d]/u.test(name);
  const sure = [
    String.raw`${folder}/(?:\.rifts/)?${escaped(path)}`,
    ...(plain
      ? [String.raw`${repository}\s+repo(?:sitory)?`, String.raw`repo(?:sitory)?\s+${repository}`]
      : [repository]),
  ];
  if (found(sure.join("|"))) return "surely";
  return plain && found(`\`${repository}\`|${String.raw`${repository}(?=/\w)`}`)
    ? "maybe"
    : undefined;
};

/**
 * The repositories a task is about, as far as the call tells: those it names, and those in the
 * project folder here that its text is about. `missing` are the ones the other machine lacks.
 */
export const repositoriesOfTask = (input: {
  readonly text: string;
  readonly named: ReadonlyArray<string>;
  /** The project folder here, and the repositories in both, by their path in it. */
  readonly root: string;
  readonly here: ReadonlyArray<string>;
  readonly there: ReadonlyArray<string>;
}): { readonly missing: ReadonlyArray<string>; readonly there: ReadonlyArray<string> } => {
  const there = new Set(input.there);
  const named = input.named
    .map((path) => path.replace(/^\.\//u, "").replace(/\/+$/u, ""))
    .filter((path) => path !== "" && path !== ".");
  const found = input.here.map((path) => ({ path, about: names(input.text, input.root, path) }));
  const surely = [
    ...named,
    ...found.filter(({ about }) => about === "surely").map(({ path }) => path),
  ];
  const maybe = found.filter(({ about }) => about === "maybe").map(({ path }) => path);
  return {
    // Beside a repository that is meant for sure, such a word is taken for one of its folders.
    missing: [...new Set(surely.length > 0 ? surely : maybe)].filter((path) => !there.has(path)),
    there: [...new Set([...surely, ...maybe])].filter((path) => there.has(path)),
  };
};
