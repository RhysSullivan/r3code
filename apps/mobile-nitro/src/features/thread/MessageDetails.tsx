import { splitMarkdownDetails } from "@t3tools/client-runtime/markdown-details";
import { type ReactNode, useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import {
  markdownReferenceDefinitions,
  withReferenceDefinitions,
} from "../markdown/markdownDocument.ts";
import { MessageMediaInset } from "./MarkdownMediaRow.tsx";

const HAIRLINE = 1 / 3;
const BODY_INSET = 20;

export function mayHoldDetails(markdown: string): boolean {
  return markdown.includes("<") && /<details\b/i.test(markdown);
}

/** Folds the user opened or closed, which a list cell forgets once it shows another message. */
const openFolds = new Map<string, boolean>();

/** apps/mobile's AssistantMarkdownBlocks: `<details>` sections as folds, the text between as it is. */
export function MarkdownDetails(props: {
  /** Names the message, so its folds stay as they are while it scrolls away and back. */
  readonly identity: string;
  readonly text: string;
  readonly streaming: boolean;
  /** The reply's reference definitions, passed down by the enclosing fold. */
  readonly definitions?: ReadonlyArray<string>;
  readonly renderMarkdown: (text: string, streaming: boolean) => ReactNode;
}) {
  const m = useMessages();
  const { identity, text, streaming, renderMarkdown } = props;
  const segments = useMemo(() => splitMarkdownDetails(text, m), [text, m]);
  const definitions = useMemo(
    () => props.definitions ?? markdownReferenceDefinitions(text),
    [props.definitions, text],
  );
  if (segments.length === 1 && segments[0]!.kind === "markdown") {
    return renderMarkdown(withReferenceDefinitions(text, props.definitions ?? []), streaming);
  }
  return (
    <View>
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        const key = `${identity}:${segment.sourceOffset}`;
        if (segment.kind === "markdown") {
          return segment.markdown.trim() === "" ? null : (
            <View key={key}>
              {renderMarkdown(
                withReferenceDefinitions(segment.markdown, definitions),
                streaming && last,
              )}
            </View>
          );
        }
        return (
          <DetailsFold
            key={key}
            identity={key}
            summary={segment.summary}
            initiallyOpen={segment.open}
          >
            <MarkdownDetails
              identity={key}
              text={segment.body}
              streaming={streaming && last}
              definitions={definitions}
              renderMarkdown={renderMarkdown}
            />
          </DetailsFold>
        );
      })}
    </View>
  );
}

function DetailsFold(props: {
  readonly identity: string;
  readonly summary: string;
  readonly initiallyOpen: boolean;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  // The key above gives each fold its own state, so this reads the map once per mount.
  const [toggled, setToggled] = useState(() => openFolds.get(props.identity));
  const expanded = toggled ?? props.initiallyOpen;
  return (
    <View layout={{ marginTop: 8, marginBottom: 8 }}>
      <View layout={{ height: HAIRLINE }} style={{ background: theme.border }} />
      <Pressable
        accessibilityTitle={props.summary}
        onPress={() => {
          impactHaptic();
          openFolds.set(props.identity, !expanded);
          setToggled(!expanded);
        }}
        layout={{
          minHeight: 40,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingTop: 8,
          paddingBottom: 8,
        }}
      >
        <Icon
          name={expanded ? "chevron.down" : "chevron.right"}
          size={12}
          color={theme.iconSubtle}
        />
        <Text
          fontSize={14}
          fontWeight="medium"
          color={theme.foreground}
          numberOfLines={0}
          layout={{ flexShrink: 1, minWidth: 0 }}
        >
          {props.summary}
        </Text>
      </Pressable>
      {expanded ? (
        <View layout={{ paddingLeft: BODY_INSET, paddingBottom: 12 }}>
          <MessageMediaInset inset={BODY_INSET}>{props.children}</MessageMediaInset>
        </View>
      ) : null}
      <View layout={{ height: HAIRLINE }} style={{ background: theme.border }} />
    </View>
  );
}
