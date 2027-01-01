import type {
  TopicProjectIcon as Icon,
  TopicProjectImage,
} from "@t3tools/client-runtime/topic-projects";
import { lucideIconNode, lucideIconSvg } from "@t3tools/shared/lucideIcon";
import { Image } from "expo-image";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";
import { withUniwind } from "uniwind";

import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { useImageAssetUrlState } from "../../state/assets";

const NamedIcon = withUniwind(function NamedIcon(props: {
  readonly xml: string;
  readonly size: number;
  readonly tintColor?: string;
}) {
  return (
    <SvgXml
      xml={props.xml}
      width={props.size}
      height={props.size}
      {...(props.tintColor === undefined ? {} : { color: props.tintColor })}
    />
  );
});

/** The icon agents gave a project, drawn as on the web, or a folder. Nobody can change it here. */
export function TopicProjectIcon(props: {
  readonly icon: Icon;
  /** For a project without an icon, or with one that cannot be shown. A folder when omitted. */
  readonly fallback?: AppSymbolName;
  readonly size: number;
  readonly tintColorClassName: string;
}) {
  const { icon, fallback = "folder", ...rest } = props;
  const instead = <SymbolView {...rest} name={fallback} type="monochrome" />;
  if (icon === null) return instead;
  if (typeof icon !== "string" && "paths" in icon) {
    const paths = icon.paths.map(({ d, fillRule }) => `<path fill-rule="${fillRule}" d="${d}"/>`);
    return (
      <NamedIcon
        {...rest}
        xml={`<svg viewBox="${icon.viewBox}" fill="currentColor">${paths.join("")}</svg>`}
      />
    );
  }
  if (typeof icon !== "string") {
    return <ImageIcon {...rest} key={icon.resource.revision} image={icon} instead={instead} />;
  }
  const nodes = lucideIconNode(icon);
  return nodes === undefined ? (
    instead
  ) : (
    <NamedIcon {...rest} xml={lucideIconSvg(nodes, "currentColor")} />
  );
}

const ImageIcon = withUniwind(function ImageIcon(props: {
  readonly image: TopicProjectImage;
  readonly size: number;
  readonly instead: ReactElement;
  readonly tintColor?: string;
}) {
  const { environmentId, resource, isMask } = props.image;
  const asset = useImageAssetUrlState(environmentId, resource);
  const uri = asset._tag === "Success" ? asset.url : undefined;
  // Stays on screen while its address is signed again, whatever becomes of the new one.
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const source = loaded ?? (uri === failed ? undefined : uri);
  const isShown = loaded !== undefined;
  return (
    <View style={{ width: props.size, height: props.size }}>
      {isShown ? null : props.instead}
      {source === undefined ? null : (
        <Image
          source={{
            uri: source,
            cacheKey: `topic-project-icon:${environmentId}:${resource.slug}:${resource.revision}`,
          }}
          cachePolicy="memory-disk"
          contentFit="contain"
          accessible={false}
          onLoad={() => setLoaded(source)}
          onError={() => {
            setFailed(source);
            setLoaded(undefined);
          }}
          {...(isMask && props.tintColor !== undefined ? { tintColor: props.tintColor } : {})}
          style={{
            width: props.size,
            height: props.size,
            borderRadius: isMask ? 0 : props.size * 0.25,
            ...(isShown ? {} : { position: "absolute" as const, opacity: 0 }),
          }}
        />
      )}
    </View>
  );
});
