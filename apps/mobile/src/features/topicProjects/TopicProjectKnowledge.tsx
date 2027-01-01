import type { TopicProjectDetail, TopicProjectDoc } from "@t3tools/contracts/topicProject";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { ListSection } from "../../components/ui/ListSection";
import { Progress } from "../../components/ui/Progress";
import { ScreenContent } from "../../components/ui/ScreenContent";
import type { OpenTopicProjectDoc } from "./TopicProjectFile";
import { pickTopicProjectFiles, type PickedTopicProjectFile } from "./pickTopicProjectFiles";
import {
  topicProjectCapacity,
  topicProjectNoteFileName,
  type TopicProjectTarget,
} from "./topicProjects";
import {
  runTopicProjectCommand,
  topicProjectCommands,
  topicProjectErrorMessage,
} from "./topicProjectsApi";
import { TopicProjectScreen } from "./TopicProjectScreen";

const writeFile = (target: TopicProjectTarget, payload: PickedTopicProjectFile) =>
  runTopicProjectCommand(topicProjectCommands.writeDoc, target.environmentId, {
    slug: target.slug,
    payload,
  });

/** Saves at once, or asks first where the server would replace a document of the same name. */
function useConfirmReplacing(docs: ReadonlyArray<TopicProjectDoc>) {
  const gt = useGT();
  return (names: ReadonlyArray<string>, onConfirm: () => void) => {
    const taken = new Set(docs.map((doc) => doc.fileName.toLowerCase()));
    const replaced = names.filter((name) => taken.has(name.toLowerCase()));
    if (replaced.length === 0) {
      onConfirm();
      return;
    }
    void Dialog.confirm({
      title: gt`Replace files with the same name?`,
      message: replaced.join("\n"),
      confirmText: gt`Replace`,
      destructive: true,
      onConfirm,
    });
  };
}

/** Everything the project's chats can read, in one list. */
export function TopicProjectFiles(props: {
  readonly target: TopicProjectTarget;
  readonly detail: TopicProjectDetail;
  readonly editable: boolean;
  readonly onOpenDoc: (doc: OpenTopicProjectDoc) => void;
  readonly onAddNote: () => void;
  readonly onReload: () => Promise<void>;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { detail, target } = props;
  const confirmReplacing = useConfirmReplacing(detail.docs);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const files = [...detail.docs, ...detail.reports];
  const { percent } = topicProjectCapacity(detail.kbStats);

  const alertErrors = (errors: ReadonlyArray<string>) => {
    if (errors.length > 0) Dialog.alert(gt`Could not add every file`, errors.join("\n\n"));
  };
  const write = async (picked: ReadonlyArray<PickedTopicProjectFile>) => {
    setUploading(true);
    const errors: string[] = [];
    for (const file of picked) {
      const result = await writeFile(target, file);
      if (result._tag === "Failure") {
        errors.push(`${file.fileName}: ${topicProjectErrorMessage(result, m)}`);
      }
    }
    await props.onReload();
    setUploading(false);
    alertErrors(errors);
  };
  const upload = async () => {
    const picked = await pickTopicProjectFiles();
    alertErrors(picked.errors);
    if (picked.files.length === 0) return;
    confirmReplacing(
      picked.files.map((file) => file.fileName),
      () => void write(picked.files),
    );
  };

  const remove = (doc: TopicProjectDoc) =>
    void Dialog.confirm({
      title: gt`Delete ${{ name: doc.fileName }}?`,
      message: gt`Chats in this project can no longer read it.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        setDeleting(doc.id);
        void runTopicProjectCommand(topicProjectCommands.removeDoc, target.environmentId, {
          slug: target.slug,
          fileName: doc.fileName,
        }).then(async (result) => {
          if (result._tag === "Failure") {
            Dialog.alert(gt`Could not delete the document`, topicProjectErrorMessage(result, m));
          }
          await props.onReload();
          setDeleting(null);
        });
      },
    });

  return (
    <TopicProjectScreen
      header={
        <AppBar
          title={gt`Files`}
          guardBack
          onBack={props.onBack}
          hideBottomBorder
          {...(props.editable
            ? {
                menus: [
                  {
                    title: gt`Add files`,
                    icon: "plus" as const,
                    items: [
                      {
                        id: "upload",
                        title: gt`Upload files`,
                        icon: "square.and.arrow.up",
                        disabled: uploading,
                        onPress: () => void upload(),
                      },
                      {
                        id: "note",
                        title: gt`Add text note`,
                        icon: "text.alignleft",
                        onPress: props.onAddNote,
                      },
                    ],
                  },
                ],
              }
            : {})}
        />
      }
    >
      <View className="gap-2">
        <Progress percent={percent} label={gt`Project capacity used`} />
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`${{ percent }}% used`}
        </Text>
      </View>
      {uploading ? <AppActivityIndicator colorClassName="accent-icon-muted" /> : null}
      {files.length > 0 ? (
        <ListSection>
          {files.map((doc) => (
            <FileRow
              key={doc.id}
              doc={doc}
              onOpen={() => props.onOpenDoc(doc)}
              deleting={deleting === doc.id}
              // Reports are written by agents, and the server only deletes documents.
              {...(props.editable && doc.kind === "doc" ? { onDelete: () => remove(doc) } : {})}
            />
          ))}
        </ListSection>
      ) : (
        <Text className="text-sm text-foreground-muted">
          {gt`No files yet. Every chat in this project can read what you add here.`}
        </Text>
      )}
    </TopicProjectScreen>
  );
}

function FileRow(props: {
  readonly doc: TopicProjectDoc;
  readonly deleting: boolean;
  readonly onOpen: () => void;
  readonly onDelete?: () => void;
}) {
  const gt = useGT();
  const { doc } = props;
  return (
    <View className="flex-row items-center">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={doc.fileName}
        className="min-h-14 min-w-0 flex-1 flex-row items-center gap-3 px-4 py-2 active:bg-subtle"
        onPress={props.onOpen}
      >
        <SymbolView name="doc.text" size={18} tintColorClassName="accent-icon-muted" />
        <Text className="min-w-0 flex-1 text-base" numberOfLines={2}>
          {doc.fileName}
        </Text>
      </Pressable>
      {props.deleting ? (
        <View className="size-11 items-center justify-center">
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        </View>
      ) : props.onDelete ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Delete ${{ name: doc.fileName }}`}
          className="size-11 items-center justify-center active:opacity-60"
          onPress={props.onDelete}
        >
          <SymbolView name="trash" size={16} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
    </View>
  );
}

/** A file written on the phone. */
export function TopicProjectNote(props: {
  readonly target: TopicProjectTarget;
  readonly docs: ReadonlyArray<TopicProjectDoc>;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly onReload: () => Promise<void>;
  readonly onBack: () => void;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const confirmReplacing = useConfirmReplacing(props.docs);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileName = topicProjectNoteFileName(title);
  const change = (next: { readonly title: string; readonly content: string }) => {
    setTitle(next.title);
    setContent(next.content);
    props.onDirtyChange(next.title.trim() !== "" || next.content.trim() !== "");
  };
  const save = async (fileName: string) => {
    setSaving(true);
    setError(null);
    const result = await writeFile(props.target, { fileName, content });
    if (result._tag === "Success") {
      await props.onReload();
      props.onSaved();
      return;
    }
    setError(topicProjectErrorMessage(result, m));
    setSaving(false);
  };
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`Add text note`}
        guardBack
        onBack={props.onBack}
        hideBottomBorder
        confirm={{
          label: gt`Add note`,
          loading: saving,
          disabled: fileName === null || content.trim() === "",
          onPress: () => {
            if (fileName !== null) confirmReplacing([fileName], () => void save(fileName));
          },
        }}
      />
      <ScreenContent>
        <KeyboardSheetBody>
          <View className="min-h-0 flex-1 gap-3">
            {error ? <ErrorBanner message={error} /> : null}
            <AppTextInput
              accessibilityLabel={gt`Title`}
              placeholder={gt`Title`}
              autoFocus
              editable={!saving}
              value={title}
              onChangeText={(next) => change({ title: next, content })}
            />
            <AppTextInput
              accessibilityLabel={gt`Note`}
              placeholder={gt`Write or paste text…`}
              multiline
              scrollEnabled
              editable={!saving}
              textAlignVertical="top"
              className="min-h-0 flex-1"
              value={content}
              onChangeText={(next) => change({ title, content: next })}
            />
          </View>
        </KeyboardSheetBody>
      </ScreenContent>
    </View>
  );
}
