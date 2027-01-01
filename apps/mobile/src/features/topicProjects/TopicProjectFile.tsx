import type { TopicProjectDocContent, TopicProjectDocKind } from "@t3tools/contracts/topicProject";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { openExternalLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { topicProjectError } from "@t3tools/client-runtime/topic-project-responses";
import type { TopicProjectTarget } from "./topicProjects";
import {
  runTopicProjectCommand,
  topicProjectCommands,
  topicProjectErrorMessage,
} from "./topicProjectsApi";
import { TopicProjectScreen } from "./TopicProjectScreen";

/** One selectable view lays out the whole text, which stalls on very long documents. */
const MAX_SHOWN_CHARACTERS = 200_000;

type Problem =
  | { readonly kind: "conflict"; readonly currentSha256: string | null }
  | { readonly kind: "failed"; readonly message: string };

interface Draft {
  readonly text: string;
  /** The version being replaced, so a save cannot undo a change made elsewhere meanwhile. */
  readonly baseSha256: string;
}

/** The project's instructions or memory as plain text, saved from the bar. */
export function TopicProjectEditor(props: {
  readonly target: TopicProjectTarget;
  readonly file: "instructions" | "memory";
  readonly title: string;
  readonly placeholder: string;
  readonly content: string;
  readonly sha256: string;
  readonly editable: boolean;
  /** Settings shown above the text. */
  readonly children?: ReactNode;
  readonly onDirtyChange: (dirty: boolean) => void;
  /** Reads the project again; its new content arrives through the props. */
  readonly onReload: () => Promise<void>;
  readonly onBack: () => void;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { content, sha256, target } = props;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const changeDraft = (next: Draft | null) => {
    setDraft(next);
    props.onDirtyChange(next !== null);
  };

  const save = async (expectedSha256: string | null) => {
    if (draft === null) return;
    setSaving(true);
    setProblem(null);
    const payload = {
      content: draft.text,
      ...(expectedSha256 === null ? {} : { expectedSha256 }),
    };
    const { environmentId, slug } = target;
    const result =
      props.file === "instructions"
        ? await runTopicProjectCommand(topicProjectCommands.writeInstructions, environmentId, {
            slug,
            payload,
          })
        : await runTopicProjectCommand(topicProjectCommands.writeMemory, environmentId, {
            slug,
            payload: { ...payload, path: "MEMORY.md" },
          });
    if (result._tag === "Success") {
      await props.onReload();
      props.onSaved();
      return;
    }
    const error = topicProjectError(result);
    setProblem(
      error?._tag === "TopicProjectConflictError"
        ? { kind: "conflict", currentSha256: error.currentSha256 }
        : { kind: "failed", message: topicProjectErrorMessage(result, m) },
    );
    setSaving(false);
  };
  const loadNewer = async () => {
    await props.onReload();
    setProblem(null);
    changeDraft(null);
  };
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={props.title}
        guardBack
        onBack={props.onBack}
        hideBottomBorder
        {...(props.editable
          ? {
              confirm: {
                label: gt`Save`,
                loading: saving,
                disabled: draft === null,
                onPress: () => void save(draft?.baseSha256 ?? null),
              },
            }
          : {})}
      />
      <ScreenContent>
        <KeyboardSheetBody>
          <View className="min-h-0 flex-1 gap-4">
            {props.children}
            {problem?.kind === "conflict" ? (
              <View className="gap-2">
                <Notice
                  tone="danger"
                  message={gt`This changed since you opened it. Your text is not saved yet.`}
                />
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    size="compact"
                    label={gt`Save mine`}
                    disabled={saving}
                    onPress={() => void save(problem.currentSha256)}
                  />
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Load the newer version`}
                    disabled={saving}
                    onPress={() => void loadNewer()}
                  />
                </View>
              </View>
            ) : problem ? (
              <ErrorBanner message={problem.message} />
            ) : null}
            <AppTextInput
              testID={`topic-project-editor:${props.file}`}
              accessibilityLabel={props.title}
              placeholder={props.placeholder}
              multiline
              scrollEnabled
              autoFocus={props.editable && content.trim() === ""}
              editable={props.editable && !saving}
              textAlignVertical="top"
              className="min-h-0 flex-1"
              value={draft?.text ?? content}
              onChangeText={(text) => {
                // Text back at the saved version leaves nothing to save.
                const baseSha256 = draft?.baseSha256 ?? sha256;
                changeDraft(
                  text === content && baseSha256 === sha256 ? null : { text, baseSha256 },
                );
              }}
            />
          </View>
        </KeyboardSheetBody>
      </ScreenContent>
    </View>
  );
}

function TopicProjectMarkdown(props: { readonly text: string }) {
  const gt = useGT();
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  const cut = props.text.length > MAX_SHOWN_CHARACTERS;
  return (
    <View className="gap-3">
      <SelectableMarkdownText
        markdown={cut ? props.text.slice(0, MAX_SHOWN_CHARACTERS) : props.text}
        textStyle={nativeTextStyle}
        onLinkPress={(href) => void openExternalLink(href, "markdown-link")}
      />
      {cut ? (
        <Text className="text-sm text-foreground-muted">
          {gt`This document is long, so only its beginning is shown.`}
        </Text>
      ) : null}
    </View>
  );
}

export interface OpenTopicProjectDoc {
  readonly kind: TopicProjectDocKind;
  readonly fileName: string;
}

const readDoc = (target: TopicProjectTarget, { kind, fileName }: OpenTopicProjectDoc) =>
  runTopicProjectCommand(topicProjectCommands.readDoc, target.environmentId, {
    slug: target.slug,
    kind,
    fileName,
  });

/** One of the project's files, read when it opens. */
export function TopicProjectDocView(props: {
  readonly target: TopicProjectTarget;
  readonly doc: OpenTopicProjectDoc;
  readonly onBack: () => void;
}) {
  const m = useMessages();
  const { environmentId, slug } = props.target;
  const { kind, fileName } = props.doc;
  const [state, setState] = useState<{
    readonly doc: TopicProjectDocContent | null;
    readonly failure: Extract<Awaited<ReturnType<typeof readDoc>>, { _tag: "Failure" }> | null;
  }>({ doc: null, failure: null });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the opened document from its machine
  useEffect(() => {
    let closed = false;
    void readDoc({ environmentId, slug }, { kind, fileName }).then((result) => {
      if (closed) return;
      setState(
        result._tag === "Success"
          ? { doc: result.value, failure: null }
          : { doc: null, failure: result },
      );
    });
    return () => {
      closed = true;
    };
  }, [environmentId, slug, kind, fileName]);
  return (
    <TopicProjectScreen
      header={<AppBar title={fileName} guardBack onBack={props.onBack} hideBottomBorder />}
    >
      {state.failure ? (
        <ErrorBanner message={topicProjectErrorMessage(state.failure, m)} />
      ) : state.doc === null ? (
        <View className="items-center py-6">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : (
        <TopicProjectMarkdown text={state.doc.content} />
      )}
    </TopicProjectScreen>
  );
}
