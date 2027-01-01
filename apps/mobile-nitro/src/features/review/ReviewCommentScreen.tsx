import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  getReviewUnifiedLineNumber,
  getSelectedReviewCommentLines,
  isFileReviewSectionId,
} from "@t3tools/shared/reviewCommentFormat";
import { msg, plural, part } from "gt-i18n";
import { useEffect, useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  beginNativePaste,
  clearDraftAttachments,
  moveDraftAttachments,
  pickDraftAttachments,
  previewDraftAttachments,
  readDraftAttachments,
  removeDraftAttachment,
  useDraftAttachments,
  useDraftImportsPending,
} from "../../state/composerAttachments.ts";
import { reviewCommentDraftKey } from "../../state/composerDrafts.ts";
import { shownDraftKey } from "../../state/openReply.ts";
import { addReviewComment } from "../../state/reviewComments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { ComposerEditor } from "../../ui/ComposerEditor.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { PrimaryButton } from "../pull-requests/PullRequestUI.tsx";
import { AttachButton, AttachmentStrip } from "../thread/AttachmentStrip.tsx";
import { useNativeReviewDiffTheme } from "./useDiffColors.ts";
import {
  EMPTY_REVIEW_COMMENT_SELECTION,
  reviewCommentSelectionAtom,
} from "./reviewCommentSelection.ts";

const PREVIEW_MAX_LINES = 8;
const LINE_HEIGHT = 22;
const MIN_FIELD_HEIGHT = 132;
const MAX_FIELD_HEIGHT = 320;

/**
 * apps/mobile's ReviewCommentComposerSheet: the selected lines and a comment, added to the
 * thread's next message with the pictures attached to it.
 */
export function ReviewCommentScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["ThreadReviewComment"];
  const target = useAtomValue(reviewCommentSelectionAtom).target;
  const [comment, setComment] = useState("");
  const diffTheme = useNativeReviewDiffTheme();
  const { uiFonts } = useAppearanceTypography();
  const { environmentId } = params;
  const [textHeight, setTextHeight] = useState(LINE_HEIGHT);
  const attachmentKey = reviewCommentDraftKey(params);
  const attachments = useDraftAttachments(attachmentKey);
  const importing = useDraftImportsPending(attachmentKey);
  const supportsFiles = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.fileAttachments !== undefined,
  );
  // Added pictures move to the message; the rest belong to the sheet and go when it closes.
  useEffect(
    () => () => clearDraftAttachments(attachmentKey, environmentId),
    [attachmentKey, environmentId],
  );

  if (target === null) {
    return (
      <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
        <NavigationBar title={{ text: m(msg("Add comment")) }} />
        <ListMessage
          icon="text.bubble"
          title={m(msg("No selection"))}
          detail={m(msg("Select a diff line or range first."))}
        />
      </View>
    );
  }

  const lines = getSelectedReviewCommentLines(target);
  const first = lines[0] === undefined ? null : getReviewUnifiedLineNumber(lines[0]);
  const last = lines.at(-1) === undefined ? null : getReviewUnifiedLineNumber(lines.at(-1)!);
  const selectionLabel =
    lines.length === 1
      ? first !== null
        ? m(msg`Line ${{ line: first }}`)
        : m(msg("File comment"))
      : first !== null && last !== null && first < last
        ? m(msg`Lines ${{ first }}-${{ last }}`)
        : m(
            msg`${plural({ count: lines.length }, { one: part`${{ count: lines.length }} lines selected`, other: part`${{ count: lines.length }} lines selected` })}`,
          );
  const isFileTarget = isFileReviewSectionId(target.sectionId);
  const canSubmit = !importing && comment.trim().length > 0;
  const messageKey = () => shownDraftKey(scopedThreadKey(params));
  const countOthers = () => readDraftAttachments(messageKey()).length;
  const quoteIcon = Platform.OS === "ios" ? "quote.bubble" : "text.bubble";

  const commit = (text: string) => {
    dismissKeyboard();
    if (!addReviewComment(params, target, text)) {
      alert(
        m(msg("Too many context items")),
        m(msg("Remove some context from the draft and try again.")),
      );
      return;
    }
    moveDraftAttachments(attachmentKey, messageKey(), environmentId);
    appAtomRegistry.set(reviewCommentSelectionAtom, EMPTY_REVIEW_COMMENT_SELECTION);
    navigation.goBack();
  };

  const submit = () => {
    if (!canSubmit) return;
    commit(comment);
  };

  const quote = () => {
    commit(comment);
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: m(msg("Add comment")), subtitle: selectionLabel }} />
      <ScrollPage
        lazy
        gap={12}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={16}
        background={theme.screen}
      >
        <Text
          key="path"
          fontSize={13}
          color={theme.secondary}
          numberOfLines={2}
          layout={{ paddingLeft: 4 }}
        >
          {target.filePath}
        </Text>
        <View
          key="preview"
          layout={{ overflow: "hidden", paddingTop: 6, paddingBottom: 6 }}
          style={{ background: diffTheme.background, cornerRadius: 18 }}
        >
          {lines.slice(0, PREVIEW_MAX_LINES).map((line) => (
            <View
              key={line.id}
              layout={{ flexDirection: "row", gap: 8, paddingLeft: 10, paddingRight: 10 }}
              style={
                line.change === "add"
                  ? { background: diffTheme.addBackground }
                  : line.change === "delete"
                    ? { background: diffTheme.deleteBackground }
                    : {}
              }
            >
              <Text
                fontSize={12}
                color={diffTheme.mutedText}
                layout={{ width: 36 }}
                textAlign="end"
              >
                {String(getReviewUnifiedLineNumber(line) ?? "")}
              </Text>
              <Text
                fontSize={12}
                color={diffTheme.text}
                numberOfLines={1}
                iosRenderer="label"
                layout={{ flex: 1 }}
              >
                {isFileTarget
                  ? line.content
                  : `${line.change === "add" ? "+" : line.change === "delete" ? "-" : " "} ${line.content}`}
              </Text>
            </View>
          ))}
          {lines.length > PREVIEW_MAX_LINES ? (
            <Text
              fontSize={12}
              color={diffTheme.mutedText}
              layout={{ paddingLeft: 54, paddingTop: 4 }}
            >
              {m(
                msg`${plural({ count: lines.length - PREVIEW_MAX_LINES }, { one: part`${{ count: lines.length - PREVIEW_MAX_LINES }} more line`, other: part`${{ count: lines.length - PREVIEW_MAX_LINES }} more lines` })}`,
              )}
            </Text>
          ) : null}
        </View>
        <Text key="label" fontSize={12} color={theme.secondary} layout={{ paddingLeft: 16 }}>
          {m(msg({ context: "noun, field label" })`Comment`)}
        </Text>
        <View
          key="input"
          style={{ background: theme.groupedCard, cornerRadius: 20 }}
          layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 8, gap: 8 }}
        >
          <ComposerEditor
            placeholder={m(msg("Leave a comment..."))}
            textColor={theme.foreground}
            placeholderColor={theme.muted}
            fontSize={16}
            font={uiFonts.regular}
            lineHeight={LINE_HEIGHT}
            contentInsetVertical={0}
            editable
            scrollEnabled={textHeight > MAX_FIELD_HEIGHT}
            enterBehavior="newline"
            submitTitle={m(msg({ context: "verb, submit button" })`Comment`)}
            alternateSubmitTitle={m(msg({ context: "verb, submit button" })`Comment`)}
            onSubmit={submit}
            textPasteThresholdBytes={0}
            maxInputChars={0}
            layout={{
              height: Math.min(MAX_FIELD_HEIGHT, Math.max(MIN_FIELD_HEIGHT, textHeight)),
            }}
            onAttach={(editor) =>
              editor.setDocument(
                { text: comment, selectionStart: comment.length, selectionEnd: comment.length },
                [],
              )
            }
            onChange={(state) => setComment(state.text)}
            onSelectionChange={() => {}}
            onContentSizeChange={(_width, next) => setTextHeight(next)}
            beginImagePaste={() => {
              const finish = beginNativePaste({
                key: attachmentKey,
                environmentId,
                existingCount: countOthers(),
                onFailure: () => {},
              });
              return async (urls, failed) => void (await finish(urls, failed));
            }}
          />
          <AttachmentStrip
            environmentId={environmentId}
            attachments={attachments}
            queued={[]}
            enabled
            onRemove={(id) => removeDraftAttachment(attachmentKey, environmentId, id)}
            onRemoveQueued={() => {}}
            onPreview={(id) => void previewDraftAttachments(attachments, id)}
            onPreviewQueued={() => {}}
          />
        </View>
        <View key="actions" layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <AttachButton
            size={44}
            enabled={!importing}
            supportsFiles={supportsFiles}
            onPick={(source) =>
              void pickDraftAttachments({
                key: attachmentKey,
                environmentId,
                source,
                readExistingCount: countOthers,
              })
            }
          />
          <View layout={{ flex: 1 }}>
            <Button
              label={m(msg({ context: "verb, quotes selected code into the prompt" })`Quote`)}
              icon={quoteIcon}
              tone="secondary"
              fullWidth
              disabled={importing}
              onPress={quote}
            />
          </View>
          <View layout={{ flex: 1 }}>
            <PrimaryButton
              tone="primary"
              label={m(msg({ context: "verb, submit button" })`Comment`)}
              enabled={canSubmit}
              onPress={submit}
            />
          </View>
        </View>
      </ScrollPage>
    </View>
  );
}
