import type {
  ComposerContextRecord,
  ElementContextDetails,
  ElementContextSource,
  ReviewCommentContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Image, Text, View } from "nitro-ui-renderer";

import monoFont from "../../assets/fonts/MesloLGS-NF-Regular.ttf";
import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useAssetUrlState } from "../../state/assets.ts";
import { useAssetImageLoader } from "../../ui/assetImages.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { openAttachment, shownPictureResource } from "../files/openAttachment.ts";
import { Markdown } from "../markdown/Markdown.tsx";
import { knownRecord } from "./composerChips.ts";
import { recordAttachment, recordPictures } from "./contextAttachments.ts";

export interface ContextSheetProps {
  readonly label: string;
  readonly record: ComposerContextRecord | undefined;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly threadRef: ScopedThreadRef;
  readonly navigation: StackNavigationProp<DetailRoutes>;
  readonly openLink: (url: string) => void;
  readonly onClose: () => void;
}

export function contextSheetTitle(props: Pick<ContextSheetProps, "label" | "record">): string {
  const record = props.record && knownRecord(props.record);
  return record?.kind === "terminal" ? record.terminalLabel : props.label;
}

/** `code` as a fenced block, whose fence is longer than any inside it. */
function fenced(code: string, language: string): string {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${code}\n${fence}`;
}

function Field(props: {
  readonly label: string;
  readonly value: string | null | undefined;
  /** Draws the value as code in this language. */
  readonly code?: "text" | "html" | "css";
}) {
  const theme = useTheme();
  if (!props.value) return null;
  return (
    <View layout={{ gap: 4 }}>
      <Text fontSize={12} color={theme.muted}>
        {props.label}
      </Text>
      {props.code !== undefined ? (
        <Markdown text={fenced(props.value, props.code)} />
      ) : (
        <Text fontSize={16} color={theme.foreground} numberOfLines={0}>
          {props.value}
        </Text>
      )}
    </View>
  );
}

function elementSource(source: ElementContextSource | null): string | null {
  if (source === null) return null;
  const position = [source.fileName, source.lineNumber, source.columnNumber];
  const known = position.indexOf(null);
  const location = position.slice(0, known === -1 ? undefined : known).join(":");
  return [source.functionName, location].filter(Boolean).join("\n");
}

function ElementFields({ element }: { readonly element: ElementContextDetails }) {
  const m = useMessages();
  return (
    <View layout={{ gap: 12 }}>
      <Field
        label={m(msg({ context: "HTML element on a web page" })`Element`)}
        value={element.componentName ?? element.tagName}
      />
      <Field
        label={m(msg({ context: "CSS selector" })`Selector`)}
        value={element.selector}
        code="text"
      />
      <Field
        label={m(msg({ context: "where an element is defined in source code" })`Source`)}
        value={elementSource(element.source)}
        code="text"
      />
      <Field label="HTML" value={element.htmlPreview} code="html" />
      <Field label={m(msg({ context: "CSS styles" })`Styles`)} value={element.styles} code="css" />
    </View>
  );
}

/** apps/mobile's ReviewCommentCard: the file and lines, what was said, and the code it is about. */
function ReviewComment({ record }: { readonly record: ReviewCommentContextRecord }) {
  const theme = useTheme();
  return (
    <View
      layout={{ gap: 12, padding: 12 }}
      style={{
        background: theme.groupedCard,
        cornerRadius: 16,
        borderColor: theme.border,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="doc.text" size={13} color={theme.muted} />
        <View layout={{ flexShrink: 1 }}>
          <Text font={monoFont} fontSize={12} color={theme.foreground} numberOfLines={1}>
            {record.filePath}
          </Text>
          <Text fontSize={12} color={theme.muted}>
            {`${record.sectionTitle} · ${record.rangeLabel}`}
          </Text>
        </View>
      </View>
      {record.text === "" ? null : <Markdown text={record.text} />}
      {record.diff === "" ? null : (
        <Markdown text={fenced(record.diff, record.fenceLanguage ?? "diff")} />
      )}
    </View>
  );
}

/** The picture a browser annotation came with. */
function Screenshot(props: {
  readonly threadRef: ScopedThreadRef;
  readonly picture: ChatAttachment;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId } = props.threadRef;
  const { name } = props.picture;
  const resource = shownPictureResource(props.picture);
  const state = useAssetUrlState(environmentId, resource);
  const loader = useAssetImageLoader(environmentId, resource, state);
  if (state._tag === "Failure") {
    return (
      <Text fontSize={16} color={theme.muted} numberOfLines={0}>
        {m(msg("Attachment unavailable. Reconnect and try again."))}
      </Text>
    );
  }
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityTitle={m(msg`Preview ${{ name }}`)}
      layout={{ height: 280 }}
    >
      {loader === null ? null : (
        <Image image={loader} resizeMode="contain" layout={{ width: "100%", height: 280 }} />
      )}
    </Pressable>
  );
}

/** apps/mobile's ComposerContextSheet: what a context chip of a sent message holds. */
export function ContextSheet(props: ContextSheetProps) {
  const theme = useTheme();
  const m = useMessages();
  const record = props.record && knownRecord(props.record);
  const screenshot =
    record?.kind === "preview-annotation"
      ? props.records
          .map(knownRecord)
          .find((entry) => entry?.contextId === record.screenshotContextId)
      : undefined;
  const picture =
    screenshot !== undefined && "attachmentId" in screenshot ? recordAttachment(screenshot) : null;
  const pullRequest = record?.kind === "review-comment" ? record.pullRequest : undefined;
  const leave = (open: () => void) => {
    props.onClose();
    open();
  };
  return (
    <ScrollPage
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {record === undefined ? (
        <Text key="unknown" fontSize={16} color={theme.foreground} numberOfLines={0}>
          {props.record === undefined
            ? m(
                msg(
                  "Context unavailable. The reference was copied without its payload. Copy it again from the original message or remove it.",
                ),
              )
            : m(
                msg(
                  "This context type is not supported by this version of the app. Its payload will be preserved when sent.",
                ),
              )}
        </Text>
      ) : null}
      {record?.kind === "terminal" ? (
        <View key="terminal" layout={{ gap: 16 }}>
          <Text fontSize={14} color={theme.muted}>
            {m(msg`Lines ${{ start: record.lineStart }}–${{ end: record.lineEnd }}`)}
          </Text>
          <Markdown text={fenced(record.text, "text")} />
        </View>
      ) : null}
      {pullRequest === undefined ? null : (
        <Field
          key="pull-request"
          label={`#${pullRequest.number} · ${
            pullRequest.isDraft
              ? m(msg({ context: "pull request state" })`draft`)
              : pullRequest.state === "open"
                ? m(msg({ context: "pull request state" })`open`)
                : pullRequest.state === "closed"
                  ? m(msg({ context: "pull request state" })`closed`)
                  : m(msg({ context: "pull request state" })`merged`)
          }`}
          value={`${pullRequest.title}\n${pullRequest.headBranch} → ${pullRequest.baseBranch}`}
        />
      )}
      {record?.kind === "review-comment" && !record.sectionId.startsWith("pull-request:") ? (
        <ReviewComment key="review" record={record} />
      ) : null}
      {record?.kind === "preview-annotation" ? (
        <View key="annotation" layout={{ gap: 16 }}>
          <Field
            label={m(msg({ context: "web page" })`Page`)}
            value={record.pageTitle ?? record.pageUrl}
          />
          <Field label="URL" value={record.pageUrl} />
          <Field label={m(msg({ context: "noun" })`Comment`)} value={record.comment} />
          <Field
            label={m(msg({ context: "selected part of a web page" })`Selection`)}
            value={record.targetSummary}
          />
          <Field label={m(msg("Requested changes"))} value={record.styleChanges.join("\n")} />
          {record.elements?.map((element, index) => (
            <ElementFields
              // oxlint-disable-next-line react/no-array-index-key -- captured elements are a fixed snapshot without IDs
              key={`${element.selector ?? element.tagName}:${index}`}
              element={element}
            />
          ))}
        </View>
      ) : null}
      {record?.kind === "element" ? (
        <View key="element" layout={{ gap: 16 }}>
          <Field label={m(msg({ context: "web page" })`Page`)} value={record.pageUrl} />
          <ElementFields element={record} />
        </View>
      ) : null}
      {record?.kind === "environment" ? (
        <Field
          key="machine"
          label={m(msg({ context: "computer" })`Machine`)}
          value={record.label}
        />
      ) : null}
      {record?.kind === "project" ? (
        <Field key="project" label={m(msg({ context: "noun" })`Project`)} value={record.name} />
      ) : null}
      {record?.kind === "skill" ? (
        <View key="skill" layout={{ gap: 12 }}>
          <Field label={m(msg({ context: "agent skill" })`Skill`)} value={record.name} />
          <Field
            label={m(msg("Description"))}
            value={m(msg("No description is available for this skill."))}
          />
        </View>
      ) : null}
      {picture === null ? null : (
        <Screenshot
          key="picture"
          threadRef={props.threadRef}
          picture={picture}
          onPress={() =>
            leave(() =>
              openAttachment(
                props.navigation,
                props.threadRef,
                picture,
                recordPictures(props.records),
              ),
            )
          }
        />
      )}
      {pullRequest !== undefined && /^https?:\/\//i.test(pullRequest.url) ? (
        <Button
          key="open-pull-request"
          label={m(msg("Open pull request"))}
          tone="secondary"
          fullWidth
          onPress={() => leave(() => props.openLink(pullRequest.url))}
        />
      ) : null}
    </ScrollPage>
  );
}
