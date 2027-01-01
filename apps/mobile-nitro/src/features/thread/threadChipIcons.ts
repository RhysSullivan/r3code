import {
  resolveProjectChipIcon,
  type ProjectChipIcon,
} from "@t3tools/client-runtime/project-chip-icon";
import {
  buildHomeProjectScopes,
  homeProjectIconFallbacksByKey,
} from "@t3tools/client-runtime/state/home-project-scopes";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FaviconColorScheme,
  resolveSvgColorScheme,
} from "@t3tools/shared/projectFaviconColorScheme";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { projectFaviconUrlAtom } from "../../state/assets.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  environmentProjects,
  environmentThreadShells,
  projectAtomOrNone,
} from "../../state/threads.ts";
import { projectChipColors } from "../../ui/theme.ts";
import { rasterizeGlyph, rasterizeSvg } from "../../ui/uikit.ts";

const TILE_PIXELS = 48;
const SVG_DATA_URL_PREFIX = "data:image/svg+xml;base64,";

// The thread list's fallbacks, shared so that a chip shows the icon of its thread's row.
const projectIconFallbacksAtom = Atom.make((get) =>
  homeProjectIconFallbacksByKey(
    buildHomeProjectScopes({
      projects: get(environmentProjects.projectsAtom),
      environmentId: null,
      projectGroupingMode: get(preferencesAtom).projectGroupingMode,
    }),
  ),
).pipe(Atom.withLabel("nitro:project-icon-fallbacks"));

class ChipIconError extends Schema.TaggedError<ChipIconError>()("ChipIconError", {
  cause: Schema.Defect(),
}) {}

async function drawTile(icon: ProjectChipIcon, scheme: FaviconColorScheme) {
  let png: ArrayBuffer;
  if (icon.kind === "favicon") {
    const svg = Result.getOrThrow(Base64.decodeString(icon.uri.slice(SVG_DATA_URL_PREFIX.length)));
    png = await rasterizeSvg(resolveSvgColorScheme(svg, scheme), TILE_PIXELS);
  } else if (icon.kind === "emoji") {
    png = await rasterizeGlyph(icon.emoji, null, TILE_PIXELS);
  } else {
    png = await rasterizeGlyph(icon.text, projectChipColors("", icon.color), TILE_PIXELS);
  }
  return `data:image/png;base64,${Base64.encode(new Uint8Array(png))}`;
}

// One picture per icon, kept across short scrolls: the renderer takes a picture's address, and it
// can draw neither SVG nor a project's letters.
const tileAtom = Atom.family(
  ({ icon, scheme }: { readonly icon: ProjectChipIcon; readonly scheme: FaviconColorScheme }) =>
    Atom.make(
      Effect.tryPromise({
        try: () => drawTile(icon, scheme),
        catch: (cause) => new ChipIconError({ cause }),
      }),
    ).pipe(Atom.setIdleTTL(60_000), Atom.withLabel("nitro:project-chip-tile")),
);

const threadChipIconAtom = Atom.family((key: string) => {
  const [scheme, environmentId, threadId] = decodeIconKey(JSON.parse(key));
  return Atom.make((get): string | null => {
    const projectId = (
      get(environmentThreadShells.threadWorkspaceAtom({ environmentId, threadId })) ??
      AsyncResult.getOrElse(
        get(
          orchestrationEnvironment.threadLinkMetadata({
            environmentId,
            input: { threadIds: [threadId] },
          }),
        ),
        () => null,
      )?.[threadId]
    )?.projectId;
    const project = get(projectAtomOrNone(environmentId, projectId));
    if (project === null) return null;
    const icon = resolveProjectChipIcon(
      project,
      get(serverEnvironment.configValueAtom(environmentId))?.scratchWorkspaceRoot,
      (source) =>
        get(
          projectFaviconUrlAtom({
            environmentId: source.environmentId,
            cwd: source.workspaceRoot,
            faviconPath: source.faviconPath ?? null,
          }),
        ),
      get(projectIconFallbacksAtom).get(`${project.environmentId}:${project.id}`),
    );
    if (icon === null) return null;
    if (icon.kind === "favicon" && !icon.uri.startsWith(SVG_DATA_URL_PREFIX)) return icon.uri;
    return AsyncResult.getOrElse(get(tileAtom({ icon, scheme })), () => null);
  }).pipe(Atom.withLabel(`nitro:thread-chip-icon:${key}`));
});

const Scheme = Schema.Literals(["light", "dark"]);
const decodeIconKey = Schema.decodeUnknownSync(Schema.Tuple([Scheme, EnvironmentId, ThreadId]));
const decodeIconsKey = Schema.decodeUnknownSync(
  Schema.Tuple([Scheme, Schema.Array(Schema.Tuple([Schema.String, EnvironmentId, ThreadId]))]),
);

/** One message's chips that name a thread, as the key of `threadChipIconsAtom`. */
export function threadChipIconsKey(
  scheme: FaviconColorScheme,
  chips: ReadonlyArray<{
    readonly url: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }>,
): string {
  return JSON.stringify([
    scheme,
    chips.map(({ url, environmentId, threadId }) => [url, environmentId, threadId]),
  ]);
}

/** The icon of each named thread's project by the chip's URL, where it has one. */
export const threadChipIconsAtom = Atom.family((key: string) => {
  const [scheme, chips] = decodeIconsKey(JSON.parse(key));
  return Atom.make((get): ReadonlyMap<string, string> => {
    const icons = new Map<string, string>();
    for (const [url, environmentId, threadId] of chips) {
      const icon = get(threadChipIconAtom(JSON.stringify([scheme, environmentId, threadId])));
      if (icon !== null) icons.set(url, icon);
    }
    return icons;
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("nitro:thread-chip-icons"));
});
