import { createContext } from "react";

import { AppText as Text } from "../../components/ui/AppText";

/** True where a row already puts the name under the picture or clip, which then leaves it out. */
export const MarkdownMediaCaptionedContext = createContext(false);

/** The name under a picture or clip, which is read out by that same name already. */
export function MarkdownMediaCaption(props: {
  readonly name: string | null;
  readonly align?: "left" | "center" | "right" | undefined;
}) {
  return props.name?.trim() ? (
    <Text
      aria-hidden
      selectable
      className="text-xs text-foreground-muted"
      style={props.align ? { textAlign: props.align } : undefined}
    >
      {props.name}
    </Text>
  ) : null;
}
