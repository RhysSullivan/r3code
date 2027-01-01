import { useAtomValue } from "@effect/atom-react";
import {
  toolCallLines,
  turnItemDetailRevision,
  turnItemOutputImages,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  resolveViewedImageAsset,
  toolGroupAction,
  workEntryViewedImageDimensions,
  workEntryViewedImagePath,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  formatItemFullDetail,
  type ThreadFeedActivity,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  getQuestionAnswerHistory,
  userInputRequestQuestions,
} from "@t3tools/client-runtime/work-log/user-input";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@t3tools/shared/terminalOutput";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { ScrollView, Text, View } from "nitro-ui-renderer";
import type { View as NativeView } from "nitro-ui-renderer/hybrids";
import { useMemo, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { highlightCode, highlightCommand } from "../../lib/highlights.ts";
import { copyText } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { OutputText } from "../../ui/OutputText.tsx";
import { highlightedSpans } from "../../ui/outputSpans.ts";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { renderArtifactTemplate } from "./ArtifactTemplateCard.tsx";
import { useTimelineEmbedWidth } from "./embedWidth.ts";
import { AttachmentFileCard, AttachmentImage, isImageAttachment } from "./MessageAttachments.tsx";
import { EnvironmentMessageImage, MessageMarkdown } from "./MessageMarkdown.tsx";
import type { MessageImageGallery } from "./messageImageSource.ts";
import { commandTextSpans, type WorkRowHighlighter, workRowSpans } from "./workRowSpans.logic.ts";

const COPY_FEEDBACK_MS = 1_500;
const DETAIL_LAYOUT = { paddingTop: 2, paddingBottom: 4, gap: 6 } as const;
const REASONING_LAYOUT = { marginLeft: 28, paddingTop: 4, paddingBottom: 4 } as const;
const REASONING_SCROLL = { maxHeight: 240 } as const;

/** A row's settled detail, read from the server; long output does not come with the thread. */
export function workRowDetailAtom(
  environmentId: EnvironmentId,
  row: OrchestrationV2ProjectedTurnItem,
) {
  return orchestrationEnvironment.turnItem({
    environmentId,
    input: {
      threadId: row.sourceThreadId,
      itemId: row.sourceItemId,
      revision: turnItemDetailRevision(row.item),
    },
  });
}

const highlighter = (appearance: Theme["appearance"]): WorkRowHighlighter => ({
  command: (code, language) => highlightCommand(code, language, appearance),
  code: (code, language) => highlightCode(code, language, appearance),
});

/** A command in the colors of a shell. */
export const commandSpans = (command: string, theme: Theme) =>
  commandTextSpans(command, theme.foreground, highlighter(theme.appearance));

/** A workflow's script, which is JavaScript. */
export const scriptSpans = (script: string, theme: Theme) =>
  highlightedSpans(highlightCode(script, "javascript", theme.appearance), theme.foreground);

const NOT_FETCHED: ReturnType<typeof workRowDetailAtom> = Atom.make(AsyncResult.initial());

const streamsCommandOutput = (
  config: {
    readonly environment: {
      readonly capabilities: { readonly commandOutputStreaming?: boolean | undefined };
    };
  } | null,
) => config?.environment.capabilities.commandOutputStreaming === true;

/** What the user attached to an answer; each opens in the viewer. */
function AnswerAttachments(props: {
  readonly threadRef: ScopedThreadRef;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}) {
  const theme = useTheme();
  const { threadRef } = props;
  const width = Math.max(0, useTimelineEmbedWidth() - 48);
  const views = useState(() => new Map<string, NativeView>())[0];
  const images = props.attachments.filter(isImageAttachment);
  return (
    <View layout={{ gap: 6, marginLeft: 12, alignItems: "flex-start" }}>
      {props.attachments.map((attachment) =>
        isImageAttachment(attachment) ? (
          <AttachmentImage
            key={attachment.id}
            threadRef={threadRef}
            attachment={attachment}
            gallery={images}
            views={views}
            size={{ width: 160, height: 96 }}
            cornerRadius={8}
            background={theme.subtle}
          />
        ) : (
          <AttachmentFileCard
            key={attachment.id}
            threadRef={threadRef}
            attachment={attachment}
            maxWidth={width}
          />
        ),
      )}
    </View>
  );
}

/** The picture a tool opened, or those it answered with, above its text. */
function RowImages(props: {
  readonly row: ThreadFeedActivity;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly outputImages: ReturnType<typeof turnItemOutputImages>;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const width = useTimelineEmbedWidth();
  const { row, threadRef, workspaceRoot, outputImages } = props;
  const viewedPath = workEntryViewedImagePath(row.workEntry);
  const viewed =
    viewedPath === null
      ? null
      : resolveViewedImageAsset(viewedPath, { threadId: threadRef.threadId, workspaceRoot });
  const title = m(msg("Image"));
  const readGallery = (): MessageImageGallery => ({
    items: outputImages.map((resource) => ({ title, resource })),
    indexByUrl: new Map(outputImages.map(({ index }, place) => [String(index), place])),
  });
  const shared = { environmentId: threadRef.environmentId, width, navigation };
  return (
    <>
      {viewed === null || viewedPath === null ? null : (
        <EnvironmentMessageImage
          {...shared}
          sourceUrl={viewedPath}
          resource={viewed.resource}
          srcFragment={viewed.srcFragment}
          svg={/\.svg$/i.test(viewedPath)}
          title={viewed.alt}
          alt={viewed.alt}
          storedSize={workEntryViewedImageDimensions(row.workEntry)}
          readGallery={readGallery}
        />
      )}
      {outputImages.map((resource) => (
        <EnvironmentMessageImage
          key={resource.index}
          {...shared}
          sourceUrl={String(resource.index)}
          resource={resource}
          srcFragment=""
          svg={false}
          title={title}
          alt=""
          storedSize={undefined}
          readGallery={readGallery}
        />
      ))}
    </>
  );
}

/** apps/mobile's expanded work row: what was called, then what came back, live for a command. */
export function WorkRowDetail(props: {
  readonly row: ThreadFeedActivity;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly liveReasoningText: string | null;
}) {
  const { row, threadRef, workspaceRoot } = props;
  const m = useMessages();
  const theme = useTheme();
  const { environmentId } = threadRef;
  const { item, sourceThreadId, sourceItemId } = row.projectedItem;
  const streamsOutput =
    useAtomValue(serverEnvironment.configValueAtom(environmentId), streamsCommandOutput) &&
    item.type === "command_execution";
  const fetched = useAtomValue(
    row.fetchesDetail && !streamsOutput
      ? workRowDetailAtom(environmentId, row.projectedItem)
      : NOT_FETCHED,
  );
  const fetchedItem =
    AsyncResult.isSuccess(fetched) && fetched.value !== null ? (fetched.value.item ?? null) : null;
  const status = AsyncResult.isFailure(fetched)
    ? m(msg("Couldn't load output."))
    : AsyncResult.isSuccess(fetched)
      ? m(msg("Output is no longer available."))
      : m(msg("Loading output…"));

  const answer = row.workEntry.questionAnswer;
  const isRead = toolGroupAction(row.workEntry) === "read";
  const shown = fetchedItem ?? item;
  const call = isRead
    ? null
    : shown.type === "command_execution"
      ? toolCallLines({ command: shown.input })
      : shown.type === "dynamic_tool"
        ? toolCallLines({ args: shown.input })
        : null;
  const search =
    shown.type === "file_search"
      ? toolCallLines({ args: { pattern: shown.pattern } })
      : shown.type === "web_search"
        ? toolCallLines({ args: { query: shown.patterns?.join(", ") } })
        : null;
  const lines = call ?? search;
  const fullDetail =
    answer !== undefined || lines || (shown.type === "notification" && row.fetchesDetail)
      ? null
      : fetchedItem && !isRead
        ? formatItemFullDetail(row.projectedItem, fetchedItem)
        : row.getFullDetail();
  const outputImages = fetchedItem ? turnItemOutputImages(fetchedItem) : [];
  const hasImages = outputImages.length > 0 || workEntryViewedImagePath(row.workEntry) !== null;
  const output = streamsOutput
    ? null
    : shown.type === "file_search" || shown.type === "web_search"
      ? turnItemOutputText(shown)
      : fetchedItem
        ? (turnItemOutputText(fetchedItem) ??
          (fetchedItem.type === "notification"
            ? fetchedItem.summary
            : fullDetail || hasImages
              ? null
              : m(msg("No output."))))
        : row.fetchesDetail
          ? status
          : null;
  const exitCode =
    lines && shown.type === "command_execution" && shown.exitCode ? shown.exitCode : null;
  const spanInput = {
    item: shown,
    colors: { foreground: theme.foreground, muted: theme.muted, danger: theme.danger },
    highlight: highlighter(theme.appearance),
  };

  if (answer) {
    const { entries } = getQuestionAnswerHistory(answer, userInputRequestQuestions(item), m);
    return (
      <View layout={{ paddingLeft: 26, paddingTop: 8, paddingBottom: 4, gap: 8 }}>
        {entries.map(({ id, question, text, attachments }) => (
          <View key={id} layout={{ gap: 4 }}>
            {question ? (
              <Text fontSize={14} color={theme.muted}>
                {question}
              </Text>
            ) : null}
            {text ? (
              <Text fontSize={14} color={theme.foreground} layout={{ marginLeft: 12 }}>
                {text}
              </Text>
            ) : null}
            {attachments.length === 0 ? null : (
              <AnswerAttachments threadRef={threadRef} attachments={attachments} />
            )}
          </View>
        ))}
      </View>
    );
  }
  if (item.type === "reasoning") {
    const whole = fetchedItem?.type === "reasoning" ? fetchedItem : null;
    const text = whole?.text ?? props.liveReasoningText ?? item.text;
    return (
      <View layout={REASONING_LAYOUT}>
        <ScrollView layout={REASONING_SCROLL} isNestedScrollingEnabled>
          {text ? (
            <MessageMarkdown
              threadRef={threadRef}
              workspaceRoot={workspaceRoot}
              text={text}
              streaming={item.streaming}
              renderTemplate={renderArtifactTemplate}
            />
          ) : null}
          {row.fetchesDetail && whole === null ? <DetailText text={status} /> : null}
        </ScrollView>
      </View>
    );
  }
  const spans = workRowSpans({
    ...spanInput,
    call: lines,
    fullDetail,
    output,
    exitCode: streamsOutput ? null : exitCode,
  });
  return (
    <View layout={DETAIL_LAYOUT}>
      {hasImages ? (
        <RowImages
          row={row}
          threadRef={threadRef}
          workspaceRoot={workspaceRoot}
          outputImages={outputImages}
        />
      ) : null}
      {spans.length === 0 ? null : <OutputText spans={spans} />}
      {streamsOutput ? (
        <>
          <LiveCommandOutput
            environmentId={environmentId}
            threadId={sourceThreadId}
            itemId={sourceItemId}
          />
          {exitCode === null ? null : (
            <OutputText
              spans={workRowSpans({
                ...spanInput,
                call: null,
                fullDetail: null,
                output: null,
                exitCode,
              })}
            />
          )}
        </>
      ) : shown.type === "command_execution" && shown.savedOutputPath !== undefined ? (
        <CommandOutputNotice path={shown.savedOutputPath} />
      ) : null}
    </View>
  );
}

/**
 * A command's output as it comes, in the terminal's colors. It alone subscribes, so a chunk
 * redraws this one view, and closing the row ends the subscription.
 */
export function LiveCommandOutput(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  /** A box the user resizes: apps/mobile sets its lines closer, so that four fit at first. */
  readonly boxHeight?: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const result = useAtomValue(
    orchestrationEnvironment.v2.commandOutput({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, itemId: props.itemId },
    }),
  );
  const view = AsyncResult.getOrElse(result, () => null);
  const text = view?.output.text ?? "";
  const truncated = view?.output.truncated === true;
  const spans = useMemo(
    () => [
      ...(truncated ? [{ text: `${m(msg("Earlier output not shown"))}\n` }] : []),
      ...terminalOutputSpans(text.replaceAll("\t", "    "), TERMINAL_PALETTES[theme.appearance]),
    ],
    [m, text, theme.appearance, truncated],
  );
  if (text === "" && view?.savedOutputPath === undefined) {
    const status = AsyncResult.isFailure(result)
      ? m(msg("Couldn't load output."))
      : view === null
        ? m(msg("Loading output…"))
        : view.running
          ? null
          : m(msg("No output."));
    return status === null ? null : <DetailText text={status} />;
  }
  return (
    <>
      <OutputText
        spans={spans}
        followsEnd
        {...(props.boxHeight === undefined ? {} : { maxHeight: props.boxHeight, lineHeight: 16 })}
      />
      {view?.savedOutputPath === undefined ? null : (
        <CommandOutputNotice path={view.savedOutputPath} />
      )}
    </>
  );
}

/** One line about a row's output in place of the output. */
export function DetailText(props: { readonly text: string }) {
  const theme = useTheme();
  return (
    <Text fontSize={12} lineHeight={18} color={theme.muted}>
      {props.text}
    </Text>
  );
}

export function CommandOutputNotice({ path }: { path: string | null }) {
  const m = useMessages();
  const [copied, setCopied] = useState(false);
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center" }}>
      <DetailText text={m(msg("Output truncated"))} />
      {path ? (
        <Button
          tone="text"
          label={copied ? m(msg("Copied")) : m(msg("Copy log path"))}
          onPress={() => {
            copyText(path);
            setCopied(true);
            setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
          }}
        />
      ) : null}
    </View>
  );
}
