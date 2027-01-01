import { useAtomValue } from "@effect/atom-react";
import type {
  ThreadPendingUserInput,
  ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import {
  beginNativePaste,
  pickDraftAttachments,
  previewDraftAttachments,
  removeDraftAttachment,
  useDraftAttachments,
} from "../../state/composerAttachments.ts";
import { otherAnswersAttachmentCount, questionDraftKey } from "../../state/questionAttachments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { setUserInputCustomAnswer } from "../../state/threadRequests.ts";
import { ComposerEditor, type ComposerEditorHandle } from "../../ui/ComposerEditor.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { AttachButton, AttachmentStrip } from "./AttachmentStrip.tsx";

const LINE_HEIGHT = 22;
const FIELD_PADDING = 12;
const MAX_FIELD_HEIGHT = 140;

/** The written answer to an agent's question, with its files and photos, like apps/mobile's. */
export function QuestionAttachments(props: {
  readonly threadRef: ScopedThreadRef;
  readonly request: ThreadPendingUserInput;
  readonly question: ThreadUserInputQuestion;
  readonly enabled: boolean;
  readonly value: string;
  /** Command-Return, like the card's button. */
  readonly onSubmit: () => void;
}) {
  const { enabled, question, request, threadRef, value } = props;
  const { environmentId } = threadRef;
  const theme = useTheme();
  const { uiFonts } = useAppearanceTypography();
  const m = useMessages();
  const key = questionDraftKey(threadRef, request, question.id);
  const attachments = useDraftAttachments(key);
  const capabilities = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities,
  );
  const countOthers = () => otherAnswersAttachmentCount(threadRef, request, question.id);
  const editor = useRef<ComposerEditorHandle | null>(null);
  const text = useRef(value);
  const [textHeight, setTextHeight] = useState(LINE_HEIGHT);
  // The native editor owns its text. An option that takes the answer's place clears it.
  useEffect(() => {
    if (value !== "" || text.current === "") return;
    text.current = "";
    editor.current?.setDocument({ text: "", selectionStart: 0, selectionEnd: 0 }, []);
  }, [value]);
  const height = textHeight + 2 * FIELD_PADDING;
  return (
    <>
      {capabilities === undefined ? null : (
        <AttachButton
          size={44}
          enabled={enabled}
          supportsFiles={capabilities.fileAttachments !== undefined}
          onPick={(source) =>
            void pickDraftAttachments({
              key,
              environmentId,
              source,
              readExistingCount: countOthers,
            })
          }
        />
      )}
      <AttachmentStrip
        environmentId={environmentId}
        attachments={attachments}
        queued={[]}
        enabled={enabled}
        onRemove={(id) => removeDraftAttachment(key, environmentId, id)}
        onRemoveQueued={() => {}}
        onPreview={(id) => void previewDraftAttachments(attachments, id)}
        onPreviewQueued={() => {}}
      />
      <View
        layout={{ paddingLeft: 14, paddingRight: 14, borderWidth: 1 }}
        style={{
          background: theme.inputBackground,
          cornerRadius: 16,
          borderColor: theme.inputBorder,
        }}
      >
        <ComposerEditor
          placeholder={
            question.options.length === 0
              ? m(msg("Type your answer"))
              : m(msg("Or type a custom answer"))
          }
          textColor={theme.foreground}
          placeholderColor={theme.muted}
          fontSize={16}
          font={uiFonts.regular}
          lineHeight={LINE_HEIGHT}
          contentInsetVertical={FIELD_PADDING}
          editable={enabled}
          scrollEnabled={height > MAX_FIELD_HEIGHT}
          enterBehavior="newline"
          submitTitle={m(msg("Submit answer"))}
          alternateSubmitTitle={m(msg("Submit answer"))}
          onSubmit={props.onSubmit}
          textPasteThresholdBytes={0}
          maxInputChars={0}
          layout={{ height: Math.min(MAX_FIELD_HEIGHT, Math.max(52, height)) }}
          onAttach={(handle) => {
            editor.current = handle;
            const end = text.current.length;
            handle.setDocument({ text: text.current, selectionStart: end, selectionEnd: end }, []);
            return () => {
              editor.current = null;
            };
          }}
          onChange={(state) => {
            text.current = state.text;
            setUserInputCustomAnswer(threadRef, request, question, state.text);
          }}
          onSelectionChange={() => {}}
          onContentSizeChange={(_width, next) => setTextHeight(next)}
          beginImagePaste={() => {
            if (!enabled) return () => Promise.resolve();
            const finish = beginNativePaste({
              key,
              environmentId,
              existingCount: countOthers(),
              onFailure: () => {},
            });
            return async (urls, failed) => void (await finish(urls, failed));
          }}
        />
      </View>
    </>
  );
}
