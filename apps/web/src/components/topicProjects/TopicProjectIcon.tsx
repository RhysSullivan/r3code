import {
  type TopicProjectIcon as Icon,
  topicProjectIcon,
  type TopicProjectImage,
} from "@t3tools/client-runtime/topic-projects";
import { FolderIcon, type LucideIcon } from "lucide-react";
import { createElement, lazy, type ReactElement, Suspense, useState } from "react";

import { useAssetUrlState, useShownImageAssetUrlState } from "../../assets/assetUrls";
import { loadOptionalChunk } from "../../lib/chunkReloadGuard";
import { useMergedTopicProjects } from "../../lib/topicProjects";
import { cn } from "../../lib/utils";

const NamedIcon = lazy(() =>
  loadOptionalChunk(() => import("../../lib/lucideIconByName")).then(
    ({ lucideIconByName }) => ({
      default: ({ name, fallback, className }: NamedIconProps) =>
        createElement(lucideIconByName(name) ?? fallback, { "aria-hidden": true, className }),
    }),
    // Icons that cannot load must not take the row along.
    () => ({
      default: ({ fallback: Fallback, className }: NamedIconProps) => (
        <Fallback aria-hidden className={className} />
      ),
    }),
  ),
);

interface NamedIconProps {
  readonly name: string;
  readonly fallback: LucideIcon;
  readonly className: string;
}

interface IconProps {
  readonly className?: string;
  /** For a project without an icon, or with one that cannot be shown. */
  readonly fallback?: LucideIcon;
}

/** The icon agents gave a project, or a folder. Nobody can change it here. */
export function TopicProjectIcon({
  icon,
  fallback: Fallback = FolderIcon,
  ...props
}: IconProps & { readonly icon: Icon }) {
  const className = cn("size-4 shrink-0", props.className);
  const instead = <Fallback aria-hidden className={className} />;
  if (icon === null) return instead;
  if (typeof icon !== "string" && "paths" in icon) {
    return (
      <svg
        aria-hidden
        data-project-shape=""
        viewBox={icon.viewBox}
        fill="currentColor"
        className={className}
      >
        {icon.paths.map(({ d, fillRule }) => (
          <path key={d} d={d} fillRule={fillRule} />
        ))}
      </svg>
    );
  }
  if (typeof icon !== "string") {
    return (
      <ImageIcon
        key={icon.resource.revision}
        image={icon}
        instead={instead}
        className={className}
      />
    );
  }
  return (
    <Suspense fallback={instead}>
      <NamedIcon name={icon} fallback={Fallback} className={className} />
    </Suspense>
  );
}

function ImageIcon(props: {
  readonly image: TopicProjectImage;
  readonly instead: ReactElement;
  readonly className: string;
}) {
  const { environmentId, resource, isMask } = props.image;
  const live = useAssetUrlState(environmentId, resource);
  const url = useShownImageAssetUrlState(environmentId, resource, live);
  const src = url._tag === "Success" ? url.url : undefined;
  // Stays on screen while its address is signed again, whatever becomes of the new one.
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const mask = `url("${loaded}") center / contain no-repeat`;
  return (
    <>
      {loaded === null ? (
        props.instead
      ) : isMask ? (
        <span
          aria-hidden
          data-project-image=""
          className={cn("inline-block bg-current", props.className)}
          style={{ mask, WebkitMask: mask }}
        />
      ) : (
        <img
          src={loaded}
          alt=""
          data-project-image=""
          draggable={false}
          className={cn("rounded-[25%] object-contain", props.className)}
        />
      )}
      {src === undefined || src === loaded || src === failed ? null : (
        <img
          src={src}
          alt=""
          // A mask is fetched this way, so one that it would not get shows here as an error.
          crossOrigin="anonymous"
          hidden
          className="hidden"
          onLoad={() => setLoaded(src)}
          onError={() => setFailed(src)}
        />
      )}
    </>
  );
}

/** The same for a place that only knows which project it is about. */
export function TopicProjectIconOf({ slug, ...rest }: IconProps & { readonly slug: string }) {
  const project = useMergedTopicProjects().find((candidate) => candidate.slug === slug);
  return <TopicProjectIcon {...rest} icon={project ? topicProjectIcon(project) : null} />;
}
