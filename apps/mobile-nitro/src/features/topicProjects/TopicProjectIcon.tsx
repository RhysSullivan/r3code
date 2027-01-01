import { useAtomValue } from "@effect/atom-react";
import type {
  TopicProjectIcon as IconSource,
  TopicProjectImage,
} from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { lucideIconNode, lucideIconSvg } from "@t3tools/shared/lucideIcon";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { memo, type ReactElement } from "react";
import { Image } from "nitro-ui-renderer";
import { ImageLoader } from "nitro-ui-renderer/hybrids";

import { imageStore } from "../../connection/cache.ts";
import { isImage } from "../../connection/imageStore.ts";
import { watchAssetUrlState } from "../../state/assets.ts";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Icon } from "../../ui/Icon.tsx";
import { downloadImage, svgImageLoaderFor } from "../../ui/RemoteImage.tsx";

const IDLE_TTL_MS = 60 * 60_000;
// Its shape alone is used: the view gives it the color of the text beside it.
const SHAPE_COLOR = "#000";

class IconLoadError extends Schema.TaggedError<IconLoadError>()("IconLoadError", {
  cause: Schema.Defect(),
}) {}

/** The image's address once its machine can sign one, which may be after it comes back. */
function signedUrl({ environmentId, resource }: ImageKey, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined;
    let isSettled = false;
    const settle = (act: () => void) => {
      isSettled = true;
      stop?.();
      act();
    };
    signal.addEventListener("abort", () => settle(() => reject(signal.reason)), { once: true });
    stop = watchAssetUrlState(environmentId, resource, (state) => {
      if (!isSettled && state._tag === "Success") settle(() => resolve(state.url));
    });
    if (isSettled) stop();
  });
}

type ImageKey = Pick<TopicProjectImage, "environmentId" | "resource">;

// A revision's bytes never change, so each is fetched once and also shows while its machine is away.
const iconImage = Atom.family((image: ImageKey) =>
  Atom.make(
    Effect.tryPromise({
      try: async (signal) => {
        const { environmentId, resource } = image;
        const bytes = await imageStore.load(
          environmentId,
          `t3-topic-project-icon:${resource.slug}:${resource.revision}`,
          async () => downloadImage(await signedUrl(image, signal)),
          () => isRegistered(environmentId),
        );
        if (!isImage(bytes)) throw new Error("The project's icon is not an image");
        return new ImageLoader(async () => bytes, { allowCaching: true });
      },
      catch: (cause) => new IconLoadError({ cause }),
    }),
  ).pipe(Atom.setIdleTTL(IDLE_TTL_MS), Atom.withLabel("topic-project-icon")),
);

const isRegistered = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.has(environmentId);

/** The icon agents gave a project, drawn as on the web, or a folder. Nobody can change it here. */
export const TopicProjectIcon = memo(function TopicProjectIcon(props: {
  readonly icon: IconSource;
  /** For a project without an icon, or with one that cannot be shown. A folder when omitted. */
  readonly fallback?: string;
  readonly size: number;
  readonly color: string;
}) {
  const { icon, size, color } = props;
  const instead = <Icon name={props.fallback ?? "folder"} size={size} color={color} />;
  if (icon !== null && typeof icon !== "string" && "resource" in icon) {
    return <ImageIcon image={icon} size={size} color={color} instead={instead} />;
  }
  const svg = shapeSvg(icon);
  if (svg === null) return instead;
  return (
    <Image
      image={svgImageLoaderFor(`data:image/svg+xml,${encodeURIComponent(svg)}`, size * 3)}
      resizeMode="contain"
      layout={{ width: size, height: size }}
      style={{ tintColor: color }}
    />
  );
});

function shapeSvg(icon: Exclude<IconSource, TopicProjectImage>): string | null {
  if (icon === null) return null;
  if (typeof icon === "string") {
    const nodes = lucideIconNode(icon);
    return nodes === undefined ? null : lucideIconSvg(nodes, SHAPE_COLOR);
  }
  const paths = icon.paths.map(({ d, fillRule }) => `<path fill-rule="${fillRule}" d="${d}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${icon.viewBox}" fill="${SHAPE_COLOR}">${paths.join("")}</svg>`;
}

function ImageIcon(props: {
  readonly image: TopicProjectImage;
  readonly size: number;
  readonly color: string;
  readonly instead: ReactElement;
}) {
  const { image, size } = props;
  // Plain-object keys compare by their fields, so every row of a project shares one image.
  const loaded = useAtomValue(
    iconImage({ environmentId: image.environmentId, resource: image.resource }),
  );
  if (!AsyncResult.isSuccess(loaded)) return props.instead;
  return (
    <Image
      image={loaded.value}
      resizeMode="contain"
      layout={{ width: size, height: size, overflow: "hidden" }}
      style={image.isMask ? { tintColor: props.color } : { cornerRadius: size * 0.25 }}
    />
  );
}
