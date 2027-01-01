import {
  topicProjectNoteFileName,
  type TopicProjectTarget,
} from "@t3tools/client-runtime/topic-project-details";
import {
  topicProjectError,
  topicProjectErrorMessage,
  type TopicProjectFailure,
} from "@t3tools/client-runtime/topic-project-responses";
import { topicProjectCapacity } from "@t3tools/client-runtime/topic-projects";
import type { TopicProjectDoc } from "@t3tools/contracts/topicProject";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useState } from "react";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { runTopicProjectCommand, topicProjectCommands } from "../../state/topicProjects.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { alert, confirm, dismissKeyboard } from "../../ui/uikit.ts";
import { FieldRow, Note, SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { useGuardedDraft } from "../settings/useGuardedDraft.ts";
import { MessageMarkdown } from "../thread/MessageMarkdown.tsx";
import { pickTopicProjectFiles } from "./pickTopicProjectFiles.ts";
import {
  reloadTopicProjectDetail,
  setTopicProjectDetail,
  useTopicProjectDetail,
} from "./topicProjectDetail.ts";
import { projectChatDraftRef } from "./topicProjects.ts";

type Navigation = StackNavigationProp<DetailRoutes>;
type PickedFile = Awaited<ReturnType<typeof pickTopicProjectFiles>>["files"][number];

export function Loading() {
  return (
    <View layout={{ alignItems: "center", paddingTop: rem(2), paddingBottom: rem(2) }}>
      <ActivityIndicator />
    </View>
  );
}

/** Draws with the project once it is read; until then, or when it can't be, says so. */
function WithDetail(props: {
  readonly target: TopicProjectTarget;
  readonly title: string;
  readonly children: (
    detail: NonNullable<ReturnType<typeof useTopicProjectDetail>["detail"]>,
  ) => ReactNode;
}) {
  const m = useMessages();
  const { detail, failure } = useTopicProjectDetail(props.target);
  if (detail !== null) return props.children(detail);
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar itemStyle="standard" title={{ text: props.title }} />
      <SettingsPage>
        {failure === null ? (
          <Loading />
        ) : (
          <Note tone="danger">{topicProjectErrorMessage(failure, m)}</Note>
        )}
      </SettingsPage>
    </View>
  );
}

interface TextDraft {
  readonly text: string;
  /** The version being replaced, so a save cannot undo a change made elsewhere meanwhile. */
  readonly baseSha256: string;
}

type Problem =
  | { readonly kind: "conflict"; readonly currentSha256: string | null }
  | { readonly kind: "failed"; readonly message: string };

/** The project's instructions or memory as plain text, saved from the bar. */
export function TopicProjectTextScreen() {
  const { file, ...target } = useRoute().params as DetailRoutes["TopicProjectText"];
  const m = useMessages();
  const title =
    file === "instructions"
      ? m(msg("Instructions"))
      : m(msg({ context: "tab, what a project remembers" })`Memory`);
  return (
    <WithDetail target={target} title={title}>
      {(detail) => (
        <TextEditor
          target={target}
          file={file}
          title={title}
          content={file === "instructions" ? detail.instructions : detail.memory}
          sha256={file === "instructions" ? detail.instructionsSha256 : detail.memorySha256}
        >
          {file === "memory" ? (
            <AccountMemoryToggle target={target} enabled={detail.memoryGeneralEnabled} />
          ) : null}
        </TextEditor>
      )}
    </WithDetail>
  );
}

function TextEditor(props: {
  readonly target: TopicProjectTarget;
  readonly file: "instructions" | "memory";
  readonly title: string;
  readonly content: string;
  readonly sha256: string;
  /** Settings shown above the text. */
  readonly children: ReactNode;
}) {
  const { content, file, sha256, target } = props;
  const { environmentId, slug } = target;
  const m = useMessages();
  const navigation = useNavigation<Navigation>();
  const editable = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { draft, setDraft, leave } = useGuardedDraft<TextDraft | null>({
    key: `topic-project:${environmentId}:${slug}:${file}`,
    initial: null,
    changed: (current) => current !== null,
    reopen: () => navigation.push("TopicProjectText", { environmentId, slug, file }),
  });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The input keeps its own text, so loading another version takes a new one.
  const [version, setVersion] = useState(0);
  const [shown, setShown] = useState(draft?.text ?? content);

  const save = async (expectedSha256: string | null) => {
    if (draft === null || saving) return;
    dismissKeyboard();
    setSaving(true);
    setProblem(null);
    const payload = {
      content: draft.text,
      ...(expectedSha256 === null ? {} : { expectedSha256 }),
    };
    const result =
      file === "instructions"
        ? await runTopicProjectCommand(topicProjectCommands.writeInstructions, environmentId, {
            slug,
            payload,
          })
        : await runTopicProjectCommand(topicProjectCommands.writeMemory, environmentId, {
            slug,
            payload: { ...payload, path: "MEMORY.md" },
          });
    if (result._tag === "Success") {
      await reloadTopicProjectDetail(target);
      leave();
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
    await reloadTopicProjectDetail(target);
    setProblem(null);
    setDraft(null);
    setVersion((current) => current + 1);
  };
  // The text a new version starts on is the one just read, not the one from when this opened.
  const [shownVersion, setShownVersion] = useState(version);
  if (shownVersion !== version) {
    setShownVersion(version);
    setShown(content);
  }
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: props.title }}
        {...(editable
          ? {
              confirm: {
                label: m(msg("Save")),
                disabled: draft === null,
                busyLabel: saving ? m(msg("Saving…")) : undefined,
                onPress: () => void save(draft?.baseSha256 ?? null),
              },
            }
          : {})}
      />
      <SettingsPage lazy>
        {props.children}
        {problem?.kind === "conflict" ? (
          <View key="conflict" layout={{ gap: 8 }}>
            <Note tone="danger">
              {m(msg("This changed since you opened it. Your text is not saved yet."))}
            </Note>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                label={m(msg("Save mine"))}
                disabled={saving}
                onPress={() => void save(problem.currentSha256)}
              />
              <Button
                compact
                tone="text"
                label={m(msg("Load the newer version"))}
                disabled={saving}
                onPress={() => void loadNewer()}
              />
            </View>
          </View>
        ) : problem === null ? null : (
          <Note key="failed" tone="danger">
            {problem.message}
          </Note>
        )}
        <GroupedSection key={`text:${version}`}>
          <FieldRow
            defaultValue={shown}
            placeholder={
              file === "instructions"
                ? m(msg("What every chat in this project should know"))
                : m(msg("Nothing remembered yet. Agents add decisions here, and so can you."))
            }
            multiline
            autoFocus={editable && content.trim() === ""}
            disabled={!editable || saving}
            onChange={(text) => {
              // Text back at the saved version leaves nothing to save.
              const baseSha256 = draft?.baseSha256 ?? sha256;
              setDraft(text === content && baseSha256 === sha256 ? null : { text, baseSha256 });
            }}
          />
        </GroupedSection>
      </SettingsPage>
    </View>
  );
}

function AccountMemoryToggle(props: {
  readonly target: TopicProjectTarget;
  readonly enabled: boolean;
}) {
  const m = useMessages();
  const { environmentId, slug } = props.target;
  const editable = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // Shows the pick at once; the project's own value takes over when the machine answers.
  const [picked, setPicked] = useState<boolean | null>(null);
  const change = async (memoryGeneralEnabled: boolean) => {
    setPicked(memoryGeneralEnabled);
    const result = await runTopicProjectCommand(topicProjectCommands.update, environmentId, {
      slug,
      payload: { memoryGeneralEnabled },
    });
    if (result._tag === "Success") setTopicProjectDetail(props.target, result.value);
    else alert(m(msg("Could not change memory")), topicProjectErrorMessage(result, m));
    setPicked(null);
  };
  return (
    <GroupedSection>
      <ToggleRow
        title={m(msg("Use account memory"))}
        description={m(msg("Chats here can also use what is remembered outside this project."))}
        value={picked ?? props.enabled}
        disabled={!editable || picked !== null}
        onChange={(value) => void change(value)}
      />
    </GroupedSection>
  );
}

const writeFile = (target: TopicProjectTarget, payload: PickedFile) =>
  runTopicProjectCommand(topicProjectCommands.writeDoc, target.environmentId, {
    slug: target.slug,
    payload,
  });

/** True at once, or after asking where the server would replace a document of the same name. */
async function confirmReplacing(
  docs: ReadonlyArray<TopicProjectDoc>,
  names: ReadonlyArray<string>,
  m: MessageResolver,
): Promise<boolean> {
  const taken = new Set(docs.map((doc) => doc.fileName.toLowerCase()));
  const replaced = names.filter((name) => taken.has(name.toLowerCase()));
  return (
    replaced.length === 0 ||
    confirm({
      title: m(msg("Replace files with the same name?")),
      message: replaced.join("\n"),
      confirmText: m(msg("Replace")),
      destructive: true,
    })
  );
}

/** Everything the project's chats can read, in one list. */
export function TopicProjectFilesScreen() {
  const target = useRoute().params as DetailRoutes["TopicProjectFiles"];
  const { environmentId, slug } = target;
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const navigation = useNavigation<Navigation>();
  const editable = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const alertErrors = (errors: ReadonlyArray<string>) => {
    if (errors.length > 0) alert(m(msg("Could not add every file")), errors.join("\n\n"));
  };
  const upload = async (docs: ReadonlyArray<TopicProjectDoc>) => {
    const picked = await pickTopicProjectFiles();
    alertErrors(picked.errors);
    if (picked.files.length === 0) return;
    const names = picked.files.map(({ fileName }) => fileName);
    if (!(await confirmReplacing(docs, names, m))) return;
    setUploading(true);
    const errors: string[] = [];
    for (const file of picked.files) {
      const result = await writeFile(target, file);
      if (result._tag === "Failure") {
        errors.push(`${file.fileName}: ${topicProjectErrorMessage(result, m)}`);
      }
    }
    await reloadTopicProjectDetail(target);
    setUploading(false);
    alertErrors(errors);
  };
  const remove = async (doc: TopicProjectDoc) => {
    const confirmed = await confirm({
      title: m(msg`Delete ${{ name: doc.fileName }}?`),
      message: m(msg("Chats in this project can no longer read it.")),
      confirmText: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    setDeleting(doc.id);
    const result = await runTopicProjectCommand(topicProjectCommands.removeDoc, environmentId, {
      slug,
      fileName: doc.fileName,
    });
    if (result._tag === "Failure") {
      alert(m(msg("Could not delete the document")), topicProjectErrorMessage(result, m));
    }
    await reloadTopicProjectDetail(target);
    setDeleting(null);
  };

  return (
    <WithDetail target={target} title={m(msg("Files"))}>
      {(detail) => {
        const files = [...detail.docs, ...detail.reports];
        const { percent } = topicProjectCapacity(detail.kbStats);
        return (
          <View layout={{ flex: 1 }}>
            <NavigationBar
              itemStyle="standard"
              title={{ text: m(msg("Files")) }}
              {...(editable
                ? {
                    menus: [
                      {
                        id: "add",
                        title: m(msg("Add files")),
                        icon: "plus",
                        items: [
                          {
                            id: "upload",
                            title: m(msg("Upload files")),
                            icon: "square.and.arrow.up",
                            disabled: uploading,
                            onPress: () => void upload(detail.docs),
                          },
                          {
                            id: "note",
                            title: m(msg("Add text note")),
                            icon: "text.alignleft",
                            onPress: () =>
                              navigation.push("TopicProjectNote", { environmentId, slug }),
                          },
                        ],
                      },
                    ],
                  }
                : {})}
            />
            <SettingsPage>
              <View key="capacity" layout={{ gap: 8 }}>
                <View
                  layout={{ height: 6, flexDirection: "row", overflow: "hidden" }}
                  style={{ background: theme.subtleStrong, cornerRadius: 3 }}
                >
                  <View
                    layout={{ width: `${percent}%`, height: 6 }}
                    style={{ background: theme.primary, cornerRadius: 3 }}
                  />
                </View>
                <Text fontSize={size("footnote")} color={theme.muted}>
                  {m(msg`${{ percent }}% used`)}
                </Text>
              </View>
              {uploading ? <ActivityIndicator key="uploading" /> : null}
              {files.length === 0 ? (
                <Text key="empty" fontSize={size("footnote")} color={theme.muted} numberOfLines={0}>
                  {m(msg("No files yet. Every chat in this project can read what you add here."))}
                </Text>
              ) : (
                <GroupedSection key="files">
                  {files.map((doc) => (
                    <FileRow
                      key={doc.id}
                      name={doc.fileName}
                      deleting={deleting === doc.id}
                      onOpen={() =>
                        navigation.push("TopicProjectDoc", {
                          environmentId,
                          slug,
                          kind: doc.kind,
                          fileName: doc.fileName,
                        })
                      }
                      // Reports are written by agents, and the server only deletes documents.
                      {...(editable && doc.kind === "doc"
                        ? { onDelete: () => void remove(doc) }
                        : {})}
                    />
                  ))}
                </GroupedSection>
              )}
            </SettingsPage>
          </View>
        );
      }}
    </WithDetail>
  );
}

function FileRow(props: {
  readonly name: string;
  readonly deleting: boolean;
  readonly onOpen: () => void;
  readonly onDelete?: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const button = { width: 44, height: 44, alignItems: "center", justifyContent: "center" } as const;
  return (
    <View layout={{ flexDirection: "row", alignItems: "center" }}>
      <Pressable
        onPress={props.onOpen}
        layout={{
          flex: 1,
          minHeight: rem(3.5),
          flexDirection: "row",
          alignItems: "center",
          gap: rem(0.75),
          paddingLeft: rem(1),
          paddingRight: rem(1),
          paddingTop: 8,
          paddingBottom: 8,
        }}
      >
        <Icon name="doc.text" size={18} color={theme.iconMuted} />
        <Text
          fontSize={size("body")}
          color={theme.foreground}
          numberOfLines={2}
          layout={{ flex: 1 }}
        >
          {props.name}
        </Text>
      </Pressable>
      {props.deleting ? (
        <View layout={button}>
          <ActivityIndicator />
        </View>
      ) : props.onDelete === undefined ? null : (
        <Pressable
          accessibilityTitle={m(msg`Delete ${{ name: props.name }}`)}
          onPress={props.onDelete}
          layout={button}
        >
          <Icon name="trash" size={16} color={theme.iconMuted} />
        </Pressable>
      )}
    </View>
  );
}

/** A file written on the phone. */
export function TopicProjectNoteScreen() {
  const target = useRoute().params as DetailRoutes["TopicProjectNote"];
  const { environmentId, slug } = target;
  const m = useMessages();
  const navigation = useNavigation<Navigation>();
  const { detail } = useTopicProjectDetail(target);
  const { draft, setDraft, leave } = useGuardedDraft({
    key: `topic-project-note:${environmentId}:${slug}`,
    initial: { title: "", content: "" },
    changed: ({ title, content }) => title.trim() !== "" || content.trim() !== "",
    reopen: () => navigation.push("TopicProjectNote", { environmentId, slug }),
  });
  const [opened] = useState(draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileName = topicProjectNoteFileName(draft.title);
  const save = async () => {
    if (fileName === null || saving) return;
    if (!(await confirmReplacing(detail?.docs ?? [], [fileName], m))) return;
    dismissKeyboard();
    setSaving(true);
    setError(null);
    const result = await writeFile(target, { fileName, content: draft.content });
    if (result._tag === "Success") {
      await reloadTopicProjectDetail(target);
      leave();
      return;
    }
    setError(topicProjectErrorMessage(result, m));
    setSaving(false);
  };
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: m(msg("Add text note")) }}
        confirm={{
          label: m(msg("Add note")),
          disabled: fileName === null || draft.content.trim() === "" || detail === null,
          busyLabel: saving ? m(msg("Saving…")) : undefined,
          onPress: () => void save(),
        }}
      />
      <SettingsPage lazy gap={12}>
        {error === null ? null : (
          <Note key="error" tone="danger">
            {error}
          </Note>
        )}
        <GroupedSection key="title">
          <FieldRow
            defaultValue={opened.title}
            placeholder={m(msg("Title"))}
            autoFocus
            disabled={saving}
            onChange={(title) => setDraft((current) => ({ ...current, title }))}
          />
        </GroupedSection>
        <GroupedSection key="note">
          <FieldRow
            defaultValue={opened.content}
            placeholder={m(msg("Write or paste text…"))}
            multiline
            disabled={saving}
            onChange={(content) => setDraft((current) => ({ ...current, content }))}
          />
        </GroupedSection>
      </SettingsPage>
    </View>
  );
}

/** One view lays out the whole text, which stalls on very long documents. */
const MAX_SHOWN_CHARACTERS = 200_000;

/** One of the project's files, read when it opens. */
export function TopicProjectDocScreen() {
  const { environmentId, slug, kind, fileName } = useRoute()
    .params as DetailRoutes["TopicProjectDoc"];
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const [state, setState] = useState<
    { readonly content: string } | { readonly failure: TopicProjectFailure } | null
  >(null);
  useEffect(() => {
    let closed = false;
    void runTopicProjectCommand(topicProjectCommands.readDoc, environmentId, {
      slug,
      kind,
      fileName,
    }).then((result) => {
      if (closed) return;
      setState(result._tag === "Success" ? { content: result.value.content } : { failure: result });
    });
    return () => {
      closed = true;
    };
  }, [environmentId, slug, kind, fileName]);
  const content = state !== null && "content" in state ? state.content : null;
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar itemStyle="standard" title={{ text: fileName }} />
      <SettingsPage gap={12}>
        {state === null ? (
          <Loading />
        ) : "failure" in state ? (
          <Note tone="danger">{topicProjectErrorMessage(state.failure, m)}</Note>
        ) : (
          <MessageMarkdown
            threadRef={projectChatDraftRef({ environmentId, slug })}
            text={state.content.slice(0, MAX_SHOWN_CHARACTERS)}
          />
        )}
        {content !== null && content.length > MAX_SHOWN_CHARACTERS ? (
          <Text fontSize={size("footnote")} color={theme.muted} numberOfLines={0}>
            {m(msg("This document is long, so only its beginning is shown."))}
          </Text>
        ) : null}
      </SettingsPage>
    </View>
  );
}
