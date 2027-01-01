import { questionOf } from "@t3tools/client-runtime/state/question-of";
import {
  createPushReplySender,
  type PushReplyMessage,
} from "@t3tools/client-runtime/push/push-reply";
import type { PushReply } from "@t3tools/client-runtime/push/notification-payload";
import { leadingAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  formatComposerContextReference,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

async function pushReplyMessage(reply: PushReply) {
  const sent: PushReplyMessage[] = [];
  await createPushReplySender({
    enqueue: async (message) => {
      sent.push(message);
    },
    restore: async () => {
      throw new Error("enqueue failed");
    },
  })(reply);
  return sent[0]!;
}

const {
  readOverride,
  showAlert,
  writeDocumentFile,
  removeCacheFiles,
  keepCacheFiles,
  environmentClears,
  unreadableDraft,
  savedEditInput,
  saveQueuedEdit,
  uuids,
  setComposerModelSelection,
  selectThreadModel,
} = vi.hoisted(() => ({
  unreadableDraft: {
    text: "Saved by another build",
    context: { version: 999 },
    newChatPicks: {
      attachments: [
        {
          id: "unread",
          kind: "file",
          path: "composer-attachments/unread.txt",
          name: "unread.txt",
          mimeType: "text/plain",
          sizeBytes: 1,
          width: 0,
          height: 0,
          thumbnailPath: "",
        },
      ],
    },
  },
  removeCacheFiles: vi.fn(async (_path: string) => {}),
  keepCacheFiles: vi.fn(async (_paths: ReadonlyArray<string>) => {}),
  showAlert: vi.fn(async () => -1),
  readOverride: vi.fn<() => Promise<string> | undefined>(),
  writeDocumentFile: vi.fn(async (_name: string, _contents: string) => {}),
  environmentClears: [] as Array<(environmentId: string) => Promise<void> | void>,
  savedEditInput: { current: undefined as unknown },
  saveQueuedEdit: { current: (): boolean => true },
  uuids: { count: 0 },
  setComposerModelSelection: vi.fn(),
  selectThreadModel: vi.fn(),
}));

vi.mock("../connection/environmentOwnedData.ts", () => ({
  clearWhenEnvironmentRemoved: (clear: (environmentId: string) => Promise<void> | void) =>
    environmentClears.push(clear),
}));

vi.mock("../platform/native.ts", () => ({
  randomUUID: () => `00000000-0000-4000-8000-${String(++uuids.count).padStart(12, "0")}`,
  t3Platform: () => ({
    readDocumentFile: async () =>
      readOverride() ??
      JSON.stringify({
        version: 1,
        unreadableDrafts: [{ key: "recovered:chat", draft: savedNewChat("Recovered", "old") }],
        drafts: {
          "recovered:chat": savedNewChat("Typed since", "new"),
          "env:idle~queued-edit~run-1": {
            text: "Unsaved edit [notes.txt](t3-context://v1/file/att-1)",
          },
          "env:stale": {
            text: "",
            context: { version: 1, records: [threadContextRecord(ref, "Build")] },
          },
          "env:stale~queued-edit~run-3": { text: "Recovered over a deleted mention" },
          "env:typing": { text: "Unsent draft" },
          "unread:thread": unreadableDraft,
          "env:typing~queued-edit~run-2": { text: "Other unsaved edit" },
        },
      }),
    writeDocumentFile,
    removeCacheFiles,
    keepCacheFiles,
  }),
}));
vi.mock("../ui/uikit.ts", () => ({ showAlert }));
vi.mock("../platform/startupTrace.ts", () => ({ whenLaunchSettled: async () => {} }));
vi.mock("./registry.ts", () => ({ appAtomRegistry: AtomRegistry.make() }));

const savedNewChat = (text: string, id: string) => ({
  text,
  newChatPicks: {
    modelSelection: { instanceId: "codex", model: id },
    attachments: [
      {
        id,
        kind: "file",
        path: `composer-attachments/${id}.txt`,
        name: `${id}.txt`,
        mimeType: "text/plain",
        sizeBytes: 1,
        width: 0,
        height: 0,
        thumbnailPath: "",
      },
    ],
  },
});
const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const {
  addComposerDraftRecord,
  clearComposerDraft,
  composerDraftContext,
  existingDraftFilesAtom,
  flushComposerDrafts,
  keepUnsentMessage,
  readComposerDraft,
  restoreComposerDraft,
  setComposerDraftText,
  setNewChatTarget,
  waitForComposerDraftsLoaded,
} = await import("./composerDrafts.ts");
const { changePromptStash, stashedPromptsAtom } = await import("./promptStash.ts");

it("moves saved drafts' files out of the cache, and tries again after a failed copy", async () => {
  // Written by a build that left them in the cache, one of them in a draft this build cannot read.
  await waitForComposerDraftsLoaded();
  // One copy for the readable drafts and one for the draft this build cannot read.
  await new Promise<void>((resolve) => {
    const copied = () => keepCacheFiles.mock.calls.length >= 2 && resolve();
    keepCacheFiles.mockImplementation(async () => void queueMicrotask(copied));
    copied();
  });
  expect(keepCacheFiles.mock.calls.flatMap(([paths]) => paths).sort()).toEqual([
    "composer-attachments/new.txt",
    "composer-attachments/old.txt",
    "composer-attachments/unread.txt",
  ]);

  const target = {
    threadId: ThreadId.make("kept"),
    environmentId: EnvironmentId.make("env"),
    projectId: ProjectId.make("project"),
    workspaceMode: null,
    baseBranch: null,
    startFromOrigin: null,
    repositories: null,
  };
  keepCacheFiles.mockClear();
  keepCacheFiles.mockRejectedValueOnce(new Error("disk full"));
  const { attachments } = savedNewChat("", "picked").newChatPicks;
  for (const _attempt of ["fails", "works", "is done"]) {
    setNewChatTarget(target, { attachments: [{ ...attachments[0]!, kind: "file" }] });
    await flushComposerDrafts();
  }
  expect(keepCacheFiles.mock.calls).toEqual([
    [["composer-attachments/picked.txt"]],
    [["composer-attachments/picked.txt"]],
  ]);
});

it("sends the renamed thread's record for a chip written before the rename", () => {
  const before = threadContextRecord(ref, "Old title");
  addComposerDraftRecord("renamed", before);
  const text = `see ${formatComposerContextReference(before)}`;

  const after = threadContextRecord(ref, "New title");
  addComposerDraftRecord("renamed", after);

  expect(composerDraftContext("renamed", text)).toEqual([after]);
});

it("does not send a record whose chip sits inside a fenced code block", () => {
  const record = threadContextRecord(ref, "Title");
  addComposerDraftRecord("fenced", record);
  const text = `\`\`\`\n${formatComposerContextReference(record)}\n\`\`\``;

  expect(composerDraftContext("fenced", text)).toEqual([]);
});

it("keeps the follow-up typed while a failed send was pending", () => {
  setComposerDraftText("pending", "Check the build");
  clearComposerDraft("pending");
  setComposerDraftText("pending", "Also check the logs");

  restoreComposerDraft("pending", "Check the build", []);

  expect(readComposerDraft("pending").text).toBe("Check the build\n\nAlso check the logs");
});

it("returns an edit left open at quit to its thread's composer only when that is empty", async () => {
  await waitForComposerDraftsLoaded();

  // The queued message keeps its attachment, so its chip stays behind.
  expect(readComposerDraft("env:idle").text).toBe("Unsaved edit ");
  expect(readComposerDraft("env:idle~queued-edit~run-1").text).toBe("");
  expect(readComposerDraft("env:stale").text).toBe("Recovered over a deleted mention");
  expect(readComposerDraft("env:typing").text).toBe("Unsent draft");
  expect(readComposerDraft("env:typing~queued-edit~run-2").text).toBe("");
});

it("writes an edit at once when the app leaves the foreground", async () => {
  setComposerDraftText("env:backgrounded", "Pasted just now");
  await flushComposerDrafts();
  expect(writeDocumentFile.mock.lastCall?.[1]).toContain("Pasted just now");
});

// regression: #69749 text typed while storage was full was lost without a word
it("warns once while drafts cannot be saved, and saves them when the app leaves", async () => {
  writeDocumentFile.mockRejectedValueOnce(new Error("disk full"));
  writeDocumentFile.mockRejectedValueOnce(new Error("disk full"));
  setComposerDraftText("env:full", "Typed while full");
  await flushComposerDrafts();
  await flushComposerDrafts();
  await vi.waitFor(() => expect(showAlert).toHaveBeenCalledOnce());
  await flushComposerDrafts();
  expect(writeDocumentFile.mock.lastCall?.[1]).toContain("Typed while full");
  expect(showAlert).toHaveBeenCalledOnce();
});

it("merges a draft it can read again into the new chat typed since, files included", async () => {
  await waitForComposerDraftsLoaded();
  expect(readComposerDraft("recovered:chat")).toMatchObject({
    text: "Recovered\n\nTyped since",
    newChatPicks: {
      modelSelection: { model: "new" },
      attachments: [{ id: "new" }, { id: "old" }],
    },
  });
});

it("keeps a draft it cannot read beside the one typed since, until its environment goes", async () => {
  const savedDocument = async () => {
    await flushComposerDrafts();
    return JSON.parse(writeDocumentFile.mock.lastCall![1]);
  };
  setComposerDraftText("unread:thread", "Typed over it");
  expect(await savedDocument()).toMatchObject({
    drafts: { "env:typing": { text: "Unsent draft" }, "unread:thread": { text: "Typed over it" } },
    unreadableDrafts: [{ key: "unread:thread", draft: unreadableDraft }],
  });

  for (const clear of environmentClears) await clear("unread");
  expect((await savedDocument()).unreadableDrafts).toBeUndefined();
});

it("keeps sent messages in the file, ahead of the next text, until they have left", async () => {
  const savedText = async () => {
    await flushComposerDrafts();
    return JSON.parse(writeDocumentFile.mock.lastCall![1]).drafts["env:sending"].text;
  };
  setComposerDraftText("env:sending", "Fix the login");
  const firstSent = keepUnsentMessage("env:sending", "Fix the login", []);
  clearComposerDraft("env:sending");
  expect(await savedText()).toBe("Fix the login");

  const secondSent = keepUnsentMessage("env:sending", "Fix the logout", []);
  setComposerDraftText("env:sending", "Update the docs");
  expect(await savedText()).toBe("Fix the login\n\nFix the logout\n\nUpdate the docs");

  firstSent();
  secondSent();
  expect(await savedText()).toBe("Update the docs");
});

it("moves a prompt with its files to the stash and swaps it back, and loses none on a failed write", async () => {
  const environmentId = EnvironmentId.make("env");
  const key = "env:stashing";
  const stash = () => appAtomRegistry.get(stashedPromptsAtom(environmentId));
  const filesOf = (draftKey: string) =>
    appAtomRegistry.get(existingDraftFilesAtom)[draftKey]?.attachments.map((file) => file.id);
  const photo = {
    id: "stashed-photo",
    path: "composer-attachments/stashed.png",
    name: "stashed.png",
    mimeType: "image/png",
    sizeBytes: 10,
    kind: "image" as const,
    width: 1,
    height: 1,
    thumbnailPath: "",
  };
  const record = threadContextRecord(ref, "Build");
  const text = `Look at ${formatComposerContextReference(record)}`;
  setComposerDraftText(key, text);
  addComposerDraftRecord(key, record);
  appAtomRegistry.set(existingDraftFilesAtom, { [key]: { environmentId, attachments: [photo] } });

  writeDocumentFile.mockRejectedValueOnce(new Error("disk full"));
  await expect(changePromptStash(environmentId, key, { kind: "stash" })).rejects.toThrow();
  expect(readComposerDraft(key).text).toBe(text);
  expect(stash()).toEqual([]);

  expect(await changePromptStash(environmentId, key, { kind: "stash" })).toBe("done");
  expect(readComposerDraft(key).text).toBe("");
  expect(filesOf(key)).toBeUndefined();
  expect(stash()).toMatchObject([{ title: "Look at Build" }]);
  await flushComposerDrafts();
  expect(JSON.parse(writeDocumentFile.mock.lastCall![1]).drafts[stash()[0]!.id].text).toBe(text);

  setComposerDraftText(key, "Something else");
  const swap = changePromptStash(environmentId, key, { kind: "restore", key: stash()[0]!.id });
  setComposerDraftText(key, "Typed meanwhile");
  expect(await swap).toBe("changed");
  expect(readComposerDraft(key).text).toBe("Typed meanwhile");
  expect(stash()).toHaveLength(1);

  expect(
    await changePromptStash(environmentId, key, { kind: "restore", key: stash()[0]!.id }),
  ).toBe("done");
  expect(readComposerDraft(key)).toMatchObject({ text, records: [record] });
  expect(filesOf(key)).toEqual(["stashed-photo"]);
  expect(stash()).toMatchObject([{ preview: "Typed meanwhile" }]);

  expect(await changePromptStash(environmentId, key, { kind: "delete", key: stash()[0]!.id })).toBe(
    "done",
  );
  expect(stash()).toEqual([]);
  expect(readComposerDraft(key).text).toBe(text);
});

it("drops a removed environment's unsent new chat, picks and files included", async () => {
  const target = {
    environmentId: EnvironmentId.make("removed"),
    threadId: ThreadId.make("unsent"),
    projectId: ProjectId.make("project"),
    workspaceMode: null,
    baseBranch: null,
    startFromOrigin: null,
    repositories: null,
  };
  const photo = {
    id: "photo",
    path: "composer-attachments/photo.png",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 10,
    kind: "image" as const,
    width: 1,
    height: 1,
    thumbnailPath: "composer-attachments/thumbnail.png",
  };
  setNewChatTarget(target, { attachments: [photo] });
  keepUnsentMessage("removed:waiting", "Fix the login", []);
  await flushComposerDrafts();
  expect(writeDocumentFile.mock.lastCall?.[1]).toContain("removed:unsent");
  expect(writeDocumentFile.mock.lastCall?.[1]).toContain("removed:waiting");

  for (const clear of environmentClears) await clear("removed");
  await flushComposerDrafts();
  expect(removeCacheFiles).toHaveBeenCalledWith(photo.path);
  expect(removeCacheFiles).toHaveBeenCalledWith(photo.thumbnailPath);
  expect(readComposerDraft("removed:unsent")).toEqual({ text: "", records: [] });
  expect(writeDocumentFile.mock.lastCall?.[1]).not.toContain("removed:");
});

vi.mock("../features/notifications/pushRegistration.ts", () => ({}));
vi.mock("../features/voice/voiceSession.ts", () => ({ globalVoiceSession: { cancel: vi.fn() } }));
vi.mock("../i18n/messages.ts", () => ({ m: (message: string) => message }));
vi.mock("./environments.ts", () => ({
  environmentCatalog: {
    catalogValueAtom: Atom.make({ entries: new Map([["destination", { enabled: true }]]) }),
  },
}));
vi.mock("./composerAttachments.ts", () => ({
  attachmentImportKeysAtom: Atom.make([]),
  draftAttachmentKeysAtom: Atom.make([]),
  clearDraftAttachments: vi.fn(),
  draftImportsPending: () => false,
  draftPastePending: () => false,
  moveDraftAttachments: vi.fn(),
  moveDraftImports: vi.fn(),
  readDraftAttachments: () => [],
  uploadAttachmentsForSend: async () => ({ _tag: "Ready", references: [] }),
}));
vi.mock("./threads.ts", () => ({
  environmentThreadShells: {
    threadRefsAtom: Atom.make([ref]),
    quietThreadShellAtom: () => shell,
  },
  setComposerModelSelection,
  selectThreadModel,
  threadEnvironment: {
    snapshotAtom: () => Atom.make(null),
    editQueuedRun: {
      run: (_: unknown, { input }: { input: unknown }) =>
        Effect.suspend(() => {
          savedEditInput.current = input;
          return saveQueuedEdit.current() ? Effect.void : Effect.fail("refused");
        }),
    },
  },
  environmentThreadDetails: {
    statusAtom: () => Atom.make("live"),
    quietThreadAtom: () => detail,
  },
}));

const runId = RunId.make("queued");
const detail = Atom.make({ projection: { runs: [{ id: runId, status: "queued" }] } }).pipe(
  Atom.keepAlive,
);

// Loading these inside a test would count their whole module graph against its timeout.
const { appAtomRegistry } = await import("./registry.ts");
const {
  beginQueuedRunEdit,
  composerDraftKey,
  installMovedThreadDrafts,
  saveQueuedRunEdit,
  selectComposerModel,
} = await import("./threadRun.ts");
const {
  addReviewComment,
  pendingReviewCommentsAtom,
  takeReviewComments,
  waitForReviewCommentsLoaded,
} = await import("./reviewComments.ts");

const { requestThreadAnswer, finishThreadAnswer, pendingThreadAnswer } =
  await import("../features/thread/threadAnswer.ts");
const { closeReply, quoteInFull, shownDraftKey, registerDraftEditor } =
  await import("./openReply.ts");

it("restores an answer during a queued edit and refreshes its quote without replacing typing", async () => {
  await waitForComposerDraftsLoaded();
  const threadRef = { ...ref, threadId: ThreadId.make("answer-test") };
  const key = composerDraftKey(threadRef);
  const ask = (id: string, text: string) =>
    questionOf({ by: "captain", threadRef, messageId: MessageId.make(id), text })!;
  const a = ask("a", "Title");
  const b = ask("b", "Another question?");
  setComposerDraftText(key, "ordinary");
  beginQueuedRunEdit(threadRef, {
    runId,
    messageId: MessageId.make("queued"),
    originalText: "waiting",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    followsThreadSelection: true,
    existingAttachments: [],
  });
  const editing = composerDraftKey(threadRef);
  setComposerDraftText(editing, "still editing");
  requestThreadAnswer(key, a, { view: "here" });
  expect(pendingThreadAnswer(key, "elsewhere")).toBeNull();
  const first = pendingThreadAnswer(key, "here")!;
  const reply = shownDraftKey(key);
  expect(composerDraftKey(threadRef)).toBe(reply);
  const typed = readComposerDraft(reply).text + "Yes";
  const detach = registerDraftEditor(reply, () => setComposerDraftText(reply, typed));
  quoteInFull(key, ask("a", "Actual question?"), "Title");
  detach();
  const text = readComposerDraft(reply).text;
  expect(leadingAssistantCitation(text).quote?.citation.text).toBe("Actual question?");
  expect(text.endsWith(" Yes")).toBe(true);
  requestThreadAnswer(key, b);
  finishThreadAnswer(first);
  expect(pendingThreadAnswer(key, undefined)).not.toBeNull();
  expect(readComposerDraft(shownDraftKey(key)).text).not.toContain(" Yes");
  requestThreadAnswer(key, a);
  expect(readComposerDraft(shownDraftKey(key)).text).toBe(text);
  closeReply();
  expect(composerDraftKey(threadRef)).toBe(editing);
  expect(readComposerDraft(editing).text).toBe("still editing");
  expect(readComposerDraft(key).text).toBe("ordinary");
  const alert = {
    ...threadRef,
    alert: "unique",
    messageId: a.messageId,
    title: a.text,
    text: "Yes",
  };
  const message = await pushReplyMessage(alert);
  expect(await pushReplyMessage(alert)).toMatchObject({
    messageId: message.messageId,
    commandId: message.commandId,
    answers: a.messageId,
  });
});

it("keeps a queued message's existing mention when the run starts during the edit", () => {
  const record = threadContextRecord({ ...ref, threadId: ThreadId.make("other") }, "Release");
  const text = `Read ${formatComposerContextReference(record)}`;
  const target = { ...ref, threadId: ThreadId.make("queued-thread") };
  const threadKey = composerDraftKey(target);
  beginQueuedRunEdit(target, {
    runId,
    messageId: MessageId.make("message"),
    originalText: text,
    existingAttachments: [],
    context: { version: 1, records: [record] },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    followsThreadSelection: true,
  });
  const revised = `${text} and summarize`;
  setComposerDraftText(composerDraftKey(target), revised);
  appAtomRegistry.set(detail, { projection: { runs: [{ id: runId, status: "running" }] } });

  expect(composerDraftKey(target)).toBe(threadKey);
  expect(readComposerDraft(threadKey).text).toBe(revised);
  expect(composerDraftContext(threadKey, revised)).toEqual([record]);
});

const shell = Atom.make<{ handoff: (typeof ref & { state: "departed" }) | null }>({
  handoff: null,
});

it("moves the unsent review note with the draft to the other machine", async () => {
  await Promise.all([waitForComposerDraftsLoaded(), waitForReviewCommentsLoaded()]);
  const to = { environmentId: EnvironmentId.make("destination"), threadId: ThreadId.make("moved") };
  const stop = installMovedThreadDrafts();
  try {
    setComposerDraftText("env:thread", "Please fix this");
    const target = {
      sectionId: "git:working-tree",
      sectionTitle: "Working tree",
      filePath: "src/main.ts",
      startIndex: 0,
      endIndex: 0,
      lines: [
        {
          change: "add",
          oldLineNumber: null,
          newLineNumber: 7,
          oldPosition: 7,
          newPosition: 7,
          content: "return 4;",
        },
      ],
    } as const;
    expect(addReviewComment(ref, target, "Use the retry limit")).toBe(true);
    const [note] = appAtomRegistry.get(pendingReviewCommentsAtom(ref));
    expect(note?.record.text).toBe("Use the retry limit");
    expect(appAtomRegistry.get(pendingReviewCommentsAtom(to))).toEqual([]);

    appAtomRegistry.set(shell, { handoff: { state: "departed", ...to } });
    const text = readComposerDraft("destination:moved").text;
    expect(text).toBe("Please fix this");
    const message = takeReviewComments(to, text);
    expect(message.context?.records).toEqual([note!.record]);
    expect(message.text).toContain(note!.reference);
    message.commit();
  } finally {
    stop();
  }
});

const threadModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const pickedModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const beginModelEdit = (threadId: string) => {
  appAtomRegistry.set(detail, { projection: { runs: [{ id: runId, status: "queued" }] } });
  const target = { environmentId: ref.environmentId, threadId: ThreadId.make(threadId) };
  beginQueuedRunEdit(target, {
    runId,
    messageId: MessageId.make("message"),
    originalText: "original",
    existingAttachments: [],
    modelSelection: threadModel,
    followsThreadSelection: true,
  });
  return target;
};

it("keeps a changed edit when another queued message asks to be edited", () => {
  const target = beginModelEdit("edit-switch");
  const draftKey = composerDraftKey(target);
  setComposerDraftText(draftKey, "changed");

  beginQueuedRunEdit(target, {
    runId: RunId.make("another-run"),
    messageId: MessageId.make("another-message"),
    originalText: "second",
    existingAttachments: [],
    modelSelection: threadModel,
    followsThreadSelection: true,
  });

  expect(composerDraftKey(target)).toBe(draftKey);
  expect(readComposerDraft(draftKey).text).toBe("changed");
});

it("saves a model picked in a queued edit on the message, not the thread", async () => {
  const target = beginModelEdit("model-save");
  expect(await saveQueuedRunEdit(target, "changed", [], [])).toBeNull();
  expect(savedEditInput.current).not.toHaveProperty("modelSelection");

  beginModelEdit("model-save");
  selectComposerModel(target, pickedModel);
  expect(await saveQueuedRunEdit(target, "changed", [], [])).toBeNull();
  expect(savedEditInput.current).toMatchObject({ modelSelection: pickedModel });
  expect(selectThreadModel).not.toHaveBeenCalled();
});

it("keeps the words typed behind a queued edit's save, once", async () => {
  const later = { text: "and that", records: [] };
  const save = async (threadId: string, threadDraft: string, failed?: "started" | "queued") => {
    const target = beginModelEdit(threadId);
    const key = `${target.environmentId}:${threadId}`;
    setComposerDraftText(key, threadDraft);
    setComposerDraftText(composerDraftKey(target), "changed and that");
    saveQueuedEdit.current = () => {
      if (failed === "started")
        appAtomRegistry.set(detail, { projection: { runs: [{ id: runId, status: "running" }] } });
      return failed === undefined;
    };
    await saveQueuedRunEdit(target, "changed", [], [], later);
    return readComposerDraft(key).text;
  };
  expect(await save("later-saved", "")).toBe("and that");
  // The words can be in the thread's draft by chance.
  expect(await save("later-same", "this and that")).toBe("this and that\n\nand that");
  expect(await save("later-moved", "", "started")).toBe("changed and that");
  expect(await save("later-beside", "this and that", "started")).toBe("this and that\n\nand that");
  // The edit is still open and has them.
  expect(await save("later-open", "", "queued")).toBe("");
});

it("returns the picked model with the edit's text when the run starts", () => {
  const target = beginModelEdit("model-recovery");
  selectComposerModel(target, pickedModel);
  setComposerDraftText(composerDraftKey(target), "changed");

  appAtomRegistry.set(detail, { projection: { runs: [{ id: runId, status: "running" }] } });
  expect(setComposerModelSelection).toHaveBeenCalledWith(target, pickedModel);
});

it("hands a reply and file to the outbox in one write and restores only that answer on rejection", async () => {
  const { savePendingSend, loadPendingSends, existingDraftFilesAtom, handledAlert } =
    await import("./composerDrafts.ts");
  const message = await pushReplyMessage({
    ...ref,
    messageId: MessageId.make("original"),
    alert: "test-alert",
    title: "Use the hose?",
    text: "Yes",
  });
  const key = "env:thread~reply~original";
  const file = { ...savedNewChat("", "late").newChatPicks.attachments[0]!, kind: "file" as const };
  const entry = { ...message, attachments: [file] };
  setComposerDraftText("env:thread", "Other draft");
  setComposerDraftText(key, entry.text);
  appAtomRegistry.update(existingDraftFilesAtom, (files) => ({
    ...files,
    [key]: { environmentId: ref.environmentId, attachments: [file] },
  }));
  await flushComposerDrafts();
  writeDocumentFile.mockRejectedValueOnce(new Error("no space"));
  await expect(
    savePendingSend({ kind: "write", entry, consume: { key, text: entry.text } }),
  ).rejects.toThrow("no space");
  expect(await loadPendingSends()).toEqual([]);
  expect(readComposerDraft(key).text).toBe(entry.text);
  expect(handledAlert(message.messageId)).toBe(false);
  await savePendingSend({ kind: "write", entry, consume: { key, text: entry.text } });
  const sent = JSON.parse(writeDocumentFile.mock.lastCall![1]);
  expect(sent.pending).toMatchObject([
    { messageId: entry.messageId, commandId: entry.commandId, attachments: [file] },
  ]);
  expect(sent.drafts[key]).toBeUndefined();
  expect(handledAlert(message.messageId)).toBe(true);
  expect(appAtomRegistry.get(existingDraftFilesAtom)[key]).toBeUndefined();
  setComposerDraftText(key, entry.text.slice(0, -3) + "Green");
  await savePendingSend({ kind: "recover", entry });
  const recovered = JSON.parse(writeDocumentFile.mock.lastCall![1]);
  expect(recovered.pending).toBeUndefined();
  expect(recovered.drafts[key]).toMatchObject({
    text: entry.text + "\n\nGreen",
    attachments: [file],
  });
  expect(readComposerDraft(key).text).toBe(recovered.drafts[key].text);
  expect(readComposerDraft("env:thread").text).toBe("Other draft");
});

it("keeps the refused answer alone if another send took its draft during recovery", async () => {
  const { savePendingSend } = await import("./composerDrafts.ts");
  const alert = { ...ref, messageId: MessageId.make("race"), title: "Use the hose?" };
  const first = {
    ...(await pushReplyMessage({ ...alert, alert: "first", text: "A" })),
    attachments: [],
  };
  const next = {
    ...(await pushReplyMessage({ ...alert, alert: "second", text: "B" })),
    attachments: [],
  };
  const key = "env:thread~reply~race";
  setComposerDraftText(key, next.text);
  const recovery = savePendingSend({ kind: "recover", entry: first });
  const send = savePendingSend({ kind: "write", entry: next, consume: { key, text: next.text } });
  await Promise.all([recovery, send]);
  await flushComposerDrafts();
  expect(readComposerDraft(key).text).toBe(first.text);
  expect(JSON.parse(writeDocumentFile.mock.lastCall![1])).toMatchObject({
    drafts: { [key]: { text: first.text } },
    pending: [{ messageId: next.messageId, text: next.text }],
  });
  await savePendingSend({ kind: "remove", entry: next });
});

it("leaves the words typed after Send was pressed when the message is saved", async () => {
  const { savePendingSend } = await import("./composerDrafts.ts");
  const entry = {
    ...(await pushReplyMessage({
      ...ref,
      messageId: MessageId.make("held"),
      title: "",
      alert: "held",
      text: "Read this",
    })),
    attachments: [],
  };
  const consumed = async (key: string, later: string) => {
    const record = threadContextRecord(ref, "Build");
    setComposerDraftText(key, `Read this ${later}`);
    await savePendingSend({
      kind: "write",
      entry,
      consume: {
        key,
        text: `Read this ${later}`,
        later: { key: "env:later", text: later, records: [record] },
      },
    });
    const drafts = JSON.parse(writeDocumentFile.mock.lastCall![1]).drafts;
    expect(drafts["env:later"]).toMatchObject({
      text: readComposerDraft("env:later").text,
      context: { records: [record] },
    });
    return drafts["env:later"].text;
  };
  // The later words of a reply join the chat's own draft, behind what waited there.
  expect(await consumed("env:later", "and that")).toBe("and that");
  expect(await consumed("env:later~reply~question", "Then ship")).toBe("and that\n\nThen ship");
  expect(readComposerDraft("env:later~reply~question").text).toBe("");
  await savePendingSend({ kind: "remove", entry });
  clearComposerDraft("env:later");
  await flushComposerDrafts();
});

it("does not eat a matching suffix in a later user edit", async () => {
  const { savePendingSend } = await import("./composerDrafts.ts");
  const key = "env:thread";
  const entry = {
    ...(await pushReplyMessage({
      ...ref,
      messageId: MessageId.make("other"),
      title: "",
      alert: "other",
      text: "B",
    })),
    attachments: [],
  };
  setComposerDraftText(key, "Later words\n\nB");
  await savePendingSend({ kind: "write", entry, consume: { key, text: "B" } });
  expect(readComposerDraft(key).text).toBe("Later words\n\nB");
  await savePendingSend({ kind: "remove", entry });
  await flushComposerDrafts();
});

describe("restoring the composer document at launch", () => {
  const key = "env:chat";
  const message = {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("chat"),
    messageId: MessageId.make("b"),
    commandId: CommandId.make("send-b"),
    text: "Send this",
    attachments: [],
    createdAt: "2026-12-31T12:00:01.000Z",
  };
  const file = "composer-drafts.json";
  const broken = '{"version":1,"drafts":{';
  const saved = () => JSON.parse(writeDocumentFile.mock.lastCall![1]);

  beforeEach(async () => {
    uuids.count = 0;
    await flushComposerDrafts();
    vi.resetModules();
    readOverride.mockReset();
    writeDocumentFile.mockClear();
  });

  it("keeps the truncated document before writing any new drafts or queued sends", async () => {
    readOverride.mockResolvedValue(broken);
    const drafts = await import("./composerDrafts.ts");
    await drafts.waitForComposerDraftsLoaded();
    expect(writeDocumentFile.mock.calls).toEqual([
      ["composer-drafts-unreadable-00000000-0000-4000-8000-000000000001.json", broken],
    ]);
    expect(showAlert).toHaveBeenCalledTimes(1);
    drafts.setComposerDraftText(key, "Still writing");
    await drafts.savePendingSend({ kind: "write", entry: message });
    await drafts.flushComposerDrafts();
    expect(writeDocumentFile.mock.lastCall![0]).toBe(file);
    expect(saved()).toMatchObject({
      drafts: { [key]: { text: "Still writing" } },
      pending: [message],
    });
  });

  it("cannot overwrite a broken document when the backup fails", async () => {
    readOverride.mockResolvedValue(broken);
    writeDocumentFile.mockRejectedValueOnce(new Error("no space"));
    const drafts = await import("./composerDrafts.ts");
    await expect(drafts.savePendingSend({ kind: "write", entry: message })).rejects.toThrow(
      "no space",
    );
    expect(writeDocumentFile.mock.calls).toEqual([
      ["composer-drafts-unreadable-00000000-0000-4000-8000-000000000001.json", broken],
    ]);
    expect(showAlert).not.toHaveBeenCalled();
    await drafts.savePendingSend({ kind: "write", entry: message });
    expect(saved().pending).toEqual([message]);
    expect(showAlert).toHaveBeenCalledTimes(1);
  });

  it("retries a read failure before saving and keeps the messages already on disk", async () => {
    readOverride.mockRejectedValueOnce(new Error("locked")).mockResolvedValue(
      JSON.stringify({
        version: 1,
        drafts: { [key]: { text: "Before" } },
        pending: [message],
      }),
    );
    const drafts = await import("./composerDrafts.ts");
    await expect(drafts.loadPendingSends()).rejects.toThrow("locked");
    expect(writeDocumentFile).not.toHaveBeenCalled();
    drafts.setComposerDraftText(key, "During");
    await drafts.flushComposerDrafts();
    expect(readOverride).toHaveBeenCalledTimes(2);
    expect(saved()).toMatchObject({
      pending: [message],
      drafts: { [key]: { text: "Before\n\nDuring" } },
    });
    expect(await drafts.loadPendingSends()).toEqual([message]);
  });

  it("sends only what was typed when the saved drafts can first be read at Send", async () => {
    readOverride
      .mockRejectedValueOnce(new Error("locked"))
      .mockResolvedValue(JSON.stringify({ version: 1, drafts: { [key]: { text: "Before" } } }));
    const drafts = await import("./composerDrafts.ts");
    await expect(drafts.loadPendingSends()).rejects.toThrow("locked");
    drafts.setComposerDraftText(key, "During");
    const entry = { ...message, text: "During" };
    await drafts.savePendingSend({ kind: "write", entry, consume: { key, text: "During" } });
    expect(drafts.readComposerDraft(key).text).toBe("Before");
    expect(saved()).toMatchObject({ pending: [entry], drafts: { [key]: { text: "Before" } } });
  });

  it("finds the machine of a draft's files when its id contains a colon", async () => {
    const attachments = savedNewChat("", "notes").newChatPicks.attachments;
    readOverride.mockResolvedValue(
      JSON.stringify({
        version: 1,
        drafts: {
          "lan:box:saved": { text: "", environmentId: "lan:box", attachments },
          "lan:box:earlier": { text: "", attachments },
          "env:earlier": { text: "", attachments },
        },
      }),
    );
    const drafts = await import("./composerDrafts.ts");
    await drafts.waitForComposerDraftsLoaded();
    const { files } = drafts.readSavedDraftState();
    expect(
      Object.fromEntries(Object.entries(files).map(([id, file]) => [id, file.environmentId])),
    ).toEqual({ "lan:box:saved": "lan:box", "lan:box:earlier": "lan:box", "env:earlier": "env" });
    drafts.setComposerDraftText("env:other", "Typed");
    await drafts.flushComposerDrafts();
    expect(saved().drafts["lan:box:earlier"].environmentId).toBe("lan:box");
  });
});
