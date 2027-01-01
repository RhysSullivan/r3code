# The name

This fork is called **R3Code**, and shows no T3 Code branding. Our source keeps upstream's "T3 Code", so that a merge brings no conflicts, and every build puts our name into the texts of `apps` and `packages`. `vp run dev` does the same while it serves them. The name, the rules and the exceptions are in [`product-name.ts`](../../scripts/lib/product-name.ts). So write "T3 Code" in new texts too; tests show it, and so does `node src/bin.ts`.

- **It reaches** string literals, templates and JSX text, after each English text was hashed for its translation. It leaves patterns, variables, other people's packages, and names such as T3 Connect or the T3 team. A plain `msg("…")` is hashed while the app runs, so with the name in it, it shows English in every language.
- **Saved text keeps the name it was saved with.** Compare it through `withCurrentProductName` from `@t3tools/shared/productName`, or use a pattern that accepts both names.
- **Some names must stay,** and are listed in `KEPT` with the reason: what the Mac keychain, folders, saved sessions or other companies know us by. Codex offers its models by that name.
- **Not renamed,** because it would lose something or needs a new app: bundle and package ids, signing, update channels, `~/.t3`, `T3CODE_*`, `t3code://` links, the `t3` command, `t3_*` tools and their `t3-code` server. The name on the phone's home screen and the Mac app's file name come with the next signed builds.
- **The logo** is a green tile with "R3" as one line of three tracks. Screens draw it from [`logo.ts`](../../packages/shared/src/logo.ts), and every icon is a file in `assets/r3code`, for every channel. Below about 40 px use the solid line (`SMALL_LOGO_PATH`, `icon-small.svg`): the tracks run together there.

`check-product-name.ts` finds what the builds cannot rename: a comparison with saved text, a pattern, upstream's logo, a name split over two elements. It reads every source file, so it is a step of the sync with upstream and not a test: run it before landing a new screen too.
