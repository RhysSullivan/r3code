import { queuedEditDraftKey } from "@t3tools/client-runtime/state/queued-edit-draft-key";
import { replyDraftKey } from "@t3tools/client-runtime/state/reply-draft-key";
import { questionOf } from "@t3tools/client-runtime/state/question-of";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EditQueuedRunInput } from "@t3tools/client-runtime/operations";
import { makeThreadRequestsResolvedAnnouncer } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  MessageId,
  RunId,
  EnvironmentId,
  RuntimeRequestId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  UNLIMITED_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  formatComposerContextReference,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  addPastedImages,
  beginNativePaste,
  addPastedTextAttachment,
  addSharedAttachmentFiles,
  attachmentSendBlockReason,
  clearDraftAttachments,
  draftImportsPending,
  moveDraftAttachments,
  pickDraftAttachments,
  readDraftAttachments,
  removeDraftAttachment,
  restoreDraftAttachments,
  startAttachmentUploads,
  takeDraftAttachments,
  uploadAttachmentsForSend,
} from "./composerAttachments.ts";
import { holdSend, takeHeldSend } from "./heldSend.ts";
import {
  composerDraftContext,
  flushComposerDrafts,
  readComposerDraft,
  reviewCommentDraftKey,
  setComposerDraftText,
  setNewChatTarget,
  waitForComposerDraftsLoaded,
} from "./composerDrafts.ts";

import {
  questionDraftKey,
  readAnswerDrafts,
  setQuestionAttachmentsAside,
  uploadedQuestionAttachments,
} from "./questionAttachments.ts";

const {
  registry,
  phaseAtoms,
  configAtoms,
  runAttachmentUploadCycle,
  upload,
  mint,
  removeUpload,
  documents,
  isReadable,
  importAttachmentFiles,
  pickDocuments,
  alert,
} = vi.hoisted(() => ({
  alert: vi.fn(),
  registry: { current: undefined as unknown },
  phaseAtoms: new Map<string, unknown>(),
  configAtoms: new Map<string, unknown>(),
  runAttachmentUploadCycle: vi.fn(),
  upload: vi.fn(),
  mint: vi.fn(),
  removeUpload: vi.fn(),
  documents: new Map<string, string>(),
  isReadable: vi.fn(async () => true),
  importAttachmentFiles: vi.fn(),
  pickDocuments: vi.fn(),
}));

vi.mock("app-t3uikit", () => ({
  T3UIKit: vi.fn(function () {
    return { importAttachmentFiles, pickDocuments };
  }),
}));
vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
vi.mock("./preferences.ts", () => ({
  readPreferences: () => ({ resizeImageAttachments: true }),
}));
vi.mock("../platform/native.ts", () => ({
  randomUUID: () => "id",
  t3Platform: () => ({
    readDocumentFile: async (name: string) => documents.get(name),
    readCacheFile: async () => undefined,
    writeDocumentFile: async (name: string, contents: string) => {
      documents.set(name, contents);
    },
    writeCacheFile: async () => {},
    keepCacheFiles: async () => {},
    removeCacheFiles: async () => {},
  }),
  fileTransfer: () => ({ upload, cancel: () => {}, isReadable }),
}));
vi.mock("../ui/uikit.ts", () => ({ showAlert: async () => {}, alert }));
vi.mock("../i18n/messages.ts", () => ({ m: String }));
vi.mock("../connection/runtime.ts", () => ({ connectionAtomRuntime: {} }));
vi.mock("./assets.ts", () => ({ assetEnvironment: {} }));
vi.mock("./registry.ts", () => ({
  get appAtomRegistry() {
    return registry.current;
  },
}));
vi.mock("./environments.ts", () => ({
  environmentPresentations: { connectionPhaseAtom: (id: string) => phaseAtoms.get(id) },
  environmentCatalog: { catalogValueAtom: Atom.make({ entries: new Map() }) },
}));
vi.mock("./server.ts", () => ({
  environmentSession: {
    sessionStateAtom: () => Atom.make({ scopes: [AuthOrchestrationOperateScope] }),
    preparedConnectionValueAtom: () => Atom.make(Option.some({ httpBaseUrl: "http://host" })),
  },
  readEnvironmentScope: () => true,
  readDirectUploadRoute: () => true,
  serverEnvironment: { configValueAtom: (id: string) => configAtoms.get(id) },
  sessionHasScope: () => true,
}));
vi.mock("@t3tools/client-runtime/state/attachments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/attachments")>()),
  createAttachmentEnvironmentAtoms: () => ({
    checkHttpOrigin: { run: () => Effect.void },
    createUploadUrl: { run: (_: unknown, input: unknown) => Effect.sync(() => mint(input)) },
    remove: {
      run: (_: unknown, { input }: any) => Effect.sync(() => removeUpload(input.attachmentId)),
    },
  }),
  runAttachmentUploadCycle,
  verifyPersistedAttachmentUpload: () => Effect.succeed({ status: "verified" }),
}));

// One module instance for the file: re-importing it per test re-evaluates the workspace packages
// it pulls in, which under a loaded CI runner outlasted the test timeout. Each test gets its own
// environment and draft key instead, since the module keys all of its state by those.
const atoms = AtomRegistry.make();
registry.current = atoms;

function environment<Phase extends string, Config>(name: string, phase: Phase, config: Config) {
  const environmentId = EnvironmentId.make(name);
  const phaseAtom = Atom.make<Phase>(phase).pipe(Atom.keepAlive);
  const configAtom = Atom.make<Config | null>(config).pipe(Atom.keepAlive);
  phaseAtoms.set(environmentId, phaseAtom);
  configAtoms.set(environmentId, configAtom);
  return { environmentId, phaseAtom, configAtom };
}

const MB = 1024 * 1024;
// A thread's draft as the app that ended left it.
const resumed = environment<"reconnecting" | "connected", unknown>("resumed", "reconnecting", {
  environment: { capabilities: { fileAttachments: { maxUploadBytes: 1e15, resumable: true } } },
});
const key = "resumed:thread";
const movie = {
  id: "movie",
  kind: "video",
  path: "composer-attachments/movie.mov",
  name: "movie.mov",
  mimeType: "video/quicktime",
  sizeBytes: 5_000 * MB,
  width: 0,
  height: 0,
  thumbnailPath: "",
} as const;
documents.set(
  "composer-drafts.json",
  JSON.stringify({ version: 1, drafts: { [key]: { text: "", attachments: [movie] } } }),
);

it("uploads a picked attachment once, after its environment has reconnected", () => {
  const serverConfig = { environment: { capabilities: {} } };
  const {
    environmentId,
    phaseAtom: phase,
    configAtom: config,
  } = environment<"reconnecting" | "connected", typeof serverConfig>(
    "reconnect",
    "reconnecting",
    serverConfig,
  );
  runAttachmentUploadCycle.mockClear();
  runAttachmentUploadCycle.mockReturnValue(
    Effect.succeed({ status: "uploaded", attachmentId: "uploaded" }),
  );

  // Android drops the socket while a system picker covers the app; the pick lands before it is back.
  restoreDraftAttachments("reconnect-draft", environmentId, [
    {
      id: "attachment",
      kind: "image",
      path: "composer-attachments/photo.png",
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 1,
      width: 1,
      height: 1,
      thumbnailPath: "",
    },
  ]);
  expect(runAttachmentUploadCycle).not.toHaveBeenCalled();

  atoms.set(phase, "connected");
  expect(runAttachmentUploadCycle).toHaveBeenCalledTimes(1);

  atoms.set(phase, "reconnecting");
  atoms.set(config, null);
  atoms.set(phase, "connected");
  atoms.set(config, serverConfig);
  expect(runAttachmentUploadCycle).toHaveBeenCalledTimes(1);
});

it("sends a folded paste as pasted text, and a picked file without a source", async () => {
  const { environmentId } = environment("paste", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  runAttachmentUploadCycle.mockReturnValue(
    Effect.succeed({ status: "uploaded", attachmentId: "uploaded" }),
  );

  await addPastedTextAttachment({ key: "paste-draft", environmentId, text: "a long paste" });
  const result = await uploadAttachmentsForSend(environmentId, [
    ...readDraftAttachments("paste-draft"),
    {
      id: "picked",
      kind: "file",
      path: "composer-attachments/notes.txt",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      width: 0,
      height: 0,
      thumbnailPath: "",
    },
  ]);

  expect(result._tag === "Ready" && result.references).toEqual([
    expect.objectContaining({ type: "file", source: { _tag: "pasted-text" } }),
    expect.not.objectContaining({ source: expect.anything() }),
  ]);

  // Reopening the same queued edit reuses its key while the canceled paste is still writing.
  const canceled = addPastedTextAttachment({ key: "queued-edit", environmentId, text: "old" });
  clearDraftAttachments("queued-edit", environmentId);
  expect(draftImportsPending("queued-edit")).toBe(false);
  const reopened = addPastedTextAttachment({
    key: "queued-edit",
    environmentId,
    text: "a long paste",
    existingAttachmentNames: ["pasted-text.txt"],
  });
  await Promise.all([canceled, reopened]);
  expect(readDraftAttachments("queued-edit").map(({ name }) => name)).toEqual([
    "pasted-text-2.txt",
  ]);
});

it("keeps a pasted picture ahead of a text pasted while the picture was copied", async () => {
  const { environmentId } = environment("added-order", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  const key = "added-order-draft";
  const copied = Promise.withResolvers<unknown>();
  importAttachmentFiles.mockReturnValueOnce(copied.promise);
  const picture = addPastedImages({
    key,
    environmentId,
    existingCount: 0,
    fileURLs: ["file:///tmp/picture.png"],
    providerFailed: false,
    onFailure: () => {},
  });
  await addPastedTextAttachment({ key, environmentId, text: "a long paste" });
  copied.resolve({
    attachments: [
      {
        path: "attachments/picture.png",
        name: "picture.png",
        mimeType: "image/png",
        sizeBytes: 12,
        width: 1,
        height: 1,
        thumbnailPath: "",
      },
    ],
    failedNames: [],
  });
  await picture;

  expect(readDraftAttachments(key).map(({ name }) => name)).toEqual([
    "picture.png",
    "pasted-text.txt",
  ]);
});

it("keeps a moved draft's text ahead of a picture still being copied when it moved", async () => {
  const { environmentId } = environment("moved-order", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  await addPastedTextAttachment({ key: "moved-order-edit", environmentId, text: "a long paste" });
  const copied = Promise.withResolvers<unknown>();
  importAttachmentFiles.mockReturnValueOnce(copied.promise);
  const picture = addPastedImages({
    key: "moved-order-edit",
    environmentId,
    existingCount: 0,
    fileURLs: ["file:///tmp/picture.png"],
    providerFailed: false,
    onFailure: () => {},
  });
  moveDraftAttachments("moved-order-edit", "moved-order-thread", environmentId);
  copied.resolve({
    attachments: [
      {
        path: "attachments/picture.png",
        name: "picture.png",
        mimeType: "image/png",
        sizeBytes: 12,
        width: 1,
        height: 1,
        thumbnailPath: "",
      },
    ],
    failedNames: [],
  });
  await picture;

  expect(readDraftAttachments("moved-order-thread").map(({ name }) => name)).toEqual([
    "pasted-text.txt",
    "picture.png",
  ]);
});

it("lands a paste still being written in the draft its queued edit moved to", async () => {
  const { environmentId } = environment("paste-moved", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  const paste = addPastedTextAttachment({ key: "moved-edit", environmentId, text: "a long paste" });

  moveDraftAttachments("moved-edit", "moved-thread", environmentId);
  expect(draftImportsPending("moved-edit")).toBe(false);
  expect(draftImportsPending("moved-thread")).toBe(true);
  await paste;

  expect(readDraftAttachments("moved-edit")).toEqual([]);
  expect(readDraftAttachments("moved-thread")).toHaveLength(1);
  expect(draftImportsPending("moved-thread")).toBe(false);
});

it("keeps a new chat queued when its upload hits a temporary server error", async () => {
  const { environmentId } = environment("temporary-error", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  runAttachmentUploadCycle.mockImplementation(
    (input: { transport: (url: string) => Effect.Effect<void, Error> }) =>
      input.transport("http://host/upload").pipe(
        Effect.match({
          onSuccess: () => ({ status: "uploaded", attachmentId: "uploaded" }),
          onFailure: (error) => ({ status: "failed", attachmentId: null, error }),
        }),
      ),
  );
  const send = () =>
    uploadAttachmentsForSend(environmentId, [
      {
        id: "picked",
        kind: "file",
        path: "composer-attachments/RpcClientError.log",
        name: "RpcClientError.log",
        mimeType: "text/plain",
        sizeBytes: 1,
        width: 0,
        height: 0,
        thumbnailPath: "",
      },
    ]);

  const answer = (result: () => Promise<{ status: number; body: string }>) =>
    upload.mockImplementationOnce(async (...args) => {
      (args[6] as () => void)();
      return result();
    });
  answer(async () => ({ status: 503, body: "" }));
  expect(await send()).toMatchObject({ _tag: "Failed", temporary: true });

  answer(async () => ({ status: 413, body: "" }));
  expect(await send()).toMatchObject({ _tag: "Failed", temporary: false });

  // The connection broke: the chat waits for the next one.
  answer(() => Promise.reject(new Error("The network connection was lost.")));
  expect(await send()).toMatchObject({ _tag: "Failed", temporary: true });

  // A missing cached file fails the same way on every attempt, whatever its name says.
  isReadable.mockResolvedValueOnce(false);
  answer(() => Promise.reject(new Error("file not found")));
  expect(await send()).toMatchObject({ _tag: "Failed", temporary: false });
});

it("keeps a refused send's finished upload when its attachments go back in the draft", async () => {
  const { environmentId } = environment("refused-send", "connected", {
    environment: { capabilities: {} },
  });
  runAttachmentUploadCycle.mockClear();
  runAttachmentUploadCycle.mockReturnValue(
    Effect.succeed({ status: "uploaded", attachmentId: "uploaded" }),
  );
  const photo = {
    id: "attachment",
    kind: "image",
    path: "composer-attachments/photo.png",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 1,
    width: 1,
    height: 1,
    thumbnailPath: "",
  } as const;
  restoreDraftAttachments("refused-draft", environmentId, [photo]);
  await uploadAttachmentsForSend(environmentId, [photo]);

  // Composer releases a refused send's hold before it puts the attachments back.
  takeDraftAttachments("refused-draft", environmentId, [photo])();
  restoreDraftAttachments("refused-draft", environmentId, [photo]);

  expect(await uploadAttachmentsForSend(environmentId, [photo])).toMatchObject({ _tag: "Ready" });
  expect(runAttachmentUploadCycle).toHaveBeenCalledTimes(1);
});

it("keeps a late paste saved with the draft while the outbox takes it", async () => {
  const { environmentId } = environment("new-chat", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  const target = {
    environmentId,
    threadId: ThreadId.make("draft"),
    projectId: ProjectId.make("project"),
    workspaceMode: null,
    baseBranch: null,
    startFromOrigin: null,
    repositories: null,
  };
  setNewChatTarget(target, { runtimeMode: "approval-required", attachments: [] });
  const key = `${environmentId}:draft`;

  await addPastedTextAttachment({ key, environmentId, text: "a long paste" });

  const attachments = readDraftAttachments(key);
  expect(attachments).toHaveLength(1);
  const release = takeDraftAttachments(key, environmentId, attachments);
  expect(readDraftAttachments(key)).toHaveLength(0);
  release();
  expect(readComposerDraft(key).newChatPicks).toEqual({
    runtimeMode: "approval-required",
    attachments,
  });
});

it("attaches a document pasted on iOS under its original name, within the server's file cap", async () => {
  const { environmentId } = environment("paste-file", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 10 } } },
  });
  const staged = "0F4C2A52-9A31-4F0E-8C55-1B2D3E4F5A6B";
  const file = (name: string, sizeBytes: number) => ({
    path: `composer-attachments/${name}`,
    name: `${staged}-${name}`,
    mimeType: "application/pdf",
    sizeBytes,
    kind: "file",
    width: 0,
    height: 0,
    thumbnailPath: "",
  });
  importAttachmentFiles.mockResolvedValue({
    attachments: [file("Q3 report 100%.pdf", 5), file("scan.pdf", 11)],
    failedNames: [],
  });
  const onFailure = vi.fn();

  await addPastedImages({
    key: "paste-file-draft",
    environmentId,
    existingCount: 0,
    fileURLs: [
      `file:///tmp/t3-composer-paste/${staged}-Q3%20report%20100%25.pdf`,
      `file:///tmp/t3-composer-paste/${staged}-scan.pdf`,
    ],
    providerFailed: false,
    onFailure,
  });

  expect(readDraftAttachments("paste-file-draft")).toMatchObject([
    { kind: "file", name: "Q3 report 100%.pdf", sizeBytes: 5 },
  ]);
  expect(onFailure).toHaveBeenCalledTimes(1);
});

it("lets a held send go out only when all its files joined the draft", async () => {
  const { environmentId } = environment("held-send", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 10 } } },
  });
  const paste = async (key: string, attachments: ReadonlyArray<object>, failed: string[]) => {
    importAttachmentFiles.mockResolvedValueOnce({ attachments, failedNames: failed });
    const pasted = addPastedImages({
      key,
      environmentId,
      existingCount: 0,
      fileURLs: ["file:///tmp/t3-composer-paste/notes.pdf"],
      providerFailed: false,
      onFailure: () => {},
    });
    holdSend(key, undefined);
    expect(draftImportsPending(key)).toBe(true);
    await pasted;
    expect(draftImportsPending(key)).toBe(false);
    return takeHeldSend(key);
  };
  const notes = {
    path: "composer-attachments/notes.pdf",
    name: "notes.pdf",
    mimeType: "application/pdf",
    sizeBytes: 5,
    kind: "file",
    width: 0,
    height: 0,
    thumbnailPath: "",
  };

  expect(await paste("held-fits", [notes], [])).toBeDefined();
  expect(readDraftAttachments("held-fits")).toHaveLength(1);
  expect(await paste("held-unreadable", [], ["notes.pdf"])).toBeUndefined();
});

it("says why a full server refused a file, whatever else failed", () => {
  const { environmentId } = environment("full-server", "connected", null);
  const statuses = {
    [`${environmentId}:other`]: { status: "failed", reason: "Lost" },
    [`${environmentId}:movie`]: { status: "failed", reason: "There is no room.", noRoom: true },
  } as const;
  const block = (...ids: string[]) =>
    attachmentSendBlockReason(
      environmentId,
      ids.map((id) => ({ id })),
      statuses,
    );

  expect(block("other", "movie")).toBe("There is no room.");
  expect(block("other")).toBe("Retry or remove the failed attachment");
  expect(block("fine")).toBeNull();
});

it("sends what the box held when Send was pressed, with later corrections but no later words", () => {
  const heldAfter = (pressed: string, ...edits: string[]) => {
    const key = `held-${edits.join()}`;
    setComposerDraftText(key, pressed);
    holdSend(key, undefined);
    for (const text of edits) setComposerDraftText(key, text);
    const held = takeHeldSend(key);
    return held && [held.text.slice(0, held.end), held.text.slice(held.end)];
  };
  expect(heldAfter("Read this")).toEqual(["Read this", ""]);
  expect(heldAfter("Read this", "Read this a", "Read this and that")).toEqual([
    "Read this",
    " and that",
  ]);
  expect(heldAfter("", "Next")).toEqual(["", "Next"]);
  // Words changed before the end, also with later ones behind them.
  expect(heldAfter("Raed this", "Raed this too", "Read this too", "Read all this too")).toEqual([
    "Read all this",
    " too",
  ]);
  // Autocorrection replaces the last word once the next one begins.
  expect(heldAfter("Read teh", "Read the ", "Read the next")).toEqual(["Read the ", "next"]);
  expect(heldAfter("Read this", "Read this too", "Read this")).toEqual(["Read this", ""]);
  expect(heldAfter("see you monday", "see you Monday")).toEqual(["see you Monday", ""]);
  expect(heldAfter("I wont", "I won't")).toEqual(["I won't", ""]);
  // Its end was taken away or is another text now, so nothing goes out by itself.
  for (const edits of [
    ["Read thi"],
    ["Read t", "Read them"],
    [""],
    ["Read this too", "Reado"],
    ["Actually wait for me"],
    ["Actually do this"],
    ["Read nothing"],
    ["Read the other one"],
  ])
    expect(heldAfter("Read this", ...edits)).toBeUndefined();
  for (const [word, other] of [
    ["Go", "No"],
    ["Start", "Stop"],
    ["Not now", "Not yet"],
  ] as const)
    expect(heldAfter(word, other)).toBeUndefined();
});

it("keeps what the server has of a file while its send is handed over", async () => {
  const { environmentId } = environment("handover", "connected", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1e15, resumable: true } } },
  });
  mint.mockReturnValue({
    attachmentId: "pending-clip",
    relativeUrl: "/upload",
    receivedBytes: 85 * MB,
  });
  const upload85 = Promise.withResolvers<never>();
  upload.mockReset();
  upload.mockReturnValue(upload85.promise);
  const clip = { ...movie, id: "clip", sizeBytes: 100 * MB };
  restoreDraftAttachments("handover-draft", environmentId, [clip]);
  await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));

  const giveBack = takeDraftAttachments("handover-draft", environmentId, [clip]);
  await new Promise<void>(queueMicrotask);
  expect(removeUpload).not.toHaveBeenCalled();
  // A failed send releases before it restores.
  giveBack();
  restoreDraftAttachments("handover-draft", environmentId, [clip]);
  await new Promise<void>(queueMicrotask);
  expect(removeUpload).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledTimes(1);

  // Nobody took it: its server was removed, or the sheet closed.
  takeDraftAttachments("handover-draft", environmentId, [clip])();
  await vi.waitFor(() => expect(removeUpload).toHaveBeenCalledExactlyOnceWith("pending-clip"));
});

const threadRefsAtom = Atom.make<ReadonlyArray<ScopedThreadRef>>([]).pipe(Atom.keepAlive);
const threadShellAtom = Atom.family((_key: string) =>
  Atom.make<{ handoff: (ScopedThreadRef & { state: "departed" }) | null }>({ handoff: null }).pipe(
    Atom.keepAlive,
  ),
);

it("holds files to the limits of the server their thread moved to while they were copied", async () => {
  const stop = installMovedThreadDrafts();
  onTestFinished(stop);
  await Promise.all([waitForComposerDraftsLoaded(), waitForReviewCommentsLoaded()]);
  const capped = (name: string, maxUploadBytes: number) =>
    environment(name, "reconnecting", {
      environment: { capabilities: { fileAttachments: { maxUploadBytes } } },
    }).environmentId;
  const small = capped("moved-small", 10);
  const large = capped("moved-large", 1_000);
  const { environmentId: noFiles } = environment("moved-no-files", "reconnecting", {
    environment: { capabilities: {} },
  });
  const file = (name: string, sizeBytes: number, kind = "file") => ({
    path: `composer-attachments/${name}`,
    name,
    mimeType: kind === "image" ? "image/png" : "text/plain",
    sizeBytes,
    kind,
    width: 0,
    height: 0,
    thumbnailPath: "",
  });
  const files = [file("photo.png", 50, "image"), file("small.txt", 5), file("large.txt", 50)];
  const share = (key: string, environmentId: EnvironmentId) =>
    addSharedAttachmentFiles({
      key,
      environmentId,
      fileURLs: files.map(({ name }) => `file:///tmp/${name}`),
    });
  const pick = (key: string, environmentId: EnvironmentId) =>
    pickDraftAttachments({ key, environmentId, source: "files", readExistingCount: () => 0 });

  for (const [name, start, copy] of [
    ["share", share, importAttachmentFiles],
    ["pick", pick, pickDocuments],
  ] as const) {
    for (const [from, to, kept] of [
      [large, small, ["photo.png", "small.txt"]],
      [large, noFiles, ["photo.png"]],
      [small, large, ["photo.png", "small.txt", "large.txt"]],
    ] as const) {
      const copied = Promise.withResolvers<unknown>();
      copy.mockReturnValueOnce(copied.promise);
      const thread = { environmentId: from, threadId: ThreadId.make(`${name}-to-${to}`) };
      const moved = { environmentId: to, threadId: ThreadId.make(`${name}-from-${from}`) };
      const key = scopedThreadKey(thread);
      atoms.set(threadRefsAtom, [thread]);
      const importing = start(key, from);
      atoms.set(threadShellAtom(key), { handoff: { state: "departed", ...moved } });
      copied.resolve({ attachments: files, failedNames: [] });
      await importing;
      expect(readDraftAttachments(key)).toEqual([]);
      expect(
        readDraftAttachments(scopedThreadKey(moved)).map((attachment) => attachment.name),
      ).toEqual(kept);
      // The first server's smaller limit must not cut the copy off.
      expect(copy.mock.lastCall?.at(-1)).toMatchObject({
        maxVideoBytes: UNLIMITED_FILE_BYTES,
      });
    }
  }
});

it("sends a picture over the image limit as it is where the server takes that", async () => {
  await waitForComposerDraftsLoaded();
  const file = (name: string, sizeBytes: number, kind = "file") => ({
    path: `composer-attachments/${name}`,
    name,
    mimeType: name.endsWith(".heic") ? "image/heic" : "image/jpeg",
    sizeBytes,
    kind,
    width: 4,
    height: 3,
    thumbnailPath: `composer-attachments/${name}-preview.jpg`,
  });
  const pair = (stem: string) => [
    file(`${stem}.heic`, 30 * MB),
    file(`${stem}.jpg`, 2 * MB, "converted"),
  ];
  const onFailure = vi.fn();
  const paths = (names: ReadonlyArray<string>) => names.map((name) => `file:///tmp/${name}`);
  const ways = [
    [
      "pick",
      pickDocuments,
      (key: string, environmentId: EnvironmentId, existing: number) =>
        pickDraftAttachments({
          key,
          environmentId,
          source: "files",
          readExistingCount: () => existing,
        }),
    ],
    [
      "paste",
      importAttachmentFiles,
      (key: string, environmentId: EnvironmentId, existing: number, names: string[]) =>
        addPastedImages({
          key,
          environmentId,
          existingCount: existing,
          fileURLs: paths(names),
          providerFailed: false,
          onFailure,
        }),
    ],
    [
      "share",
      importAttachmentFiles,
      (key: string, environmentId: EnvironmentId, _: number, names: string[]) =>
        addSharedAttachmentFiles({ key, environmentId, fileURLs: paths(names) }),
    ],
  ] as const;

  for (const [way, copy, add] of ways) {
    const run = async (maxUploadBytes: number | null, picked: ReturnType<typeof file>[]) => {
      const name = `large-${way}-${maxUploadBytes}`;
      const { environmentId } = environment(name, "reconnecting", {
        environment: {
          capabilities: maxUploadBytes === null ? {} : { fileAttachments: { maxUploadBytes } },
        },
      });
      copy.mockResolvedValueOnce({ attachments: picked, failedNames: [] });
      const names = picked.filter(({ kind }) => kind !== "converted").map(({ name }) => name);
      await add(name, environmentId, 0, names);
      return { drafts: readDraftAttachments(name), options: copy.mock.lastCall?.at(-1) };
    };

    const taken = await run(UNLIMITED_FILE_BYTES, pair("holiday"));
    expect(taken.options).toMatchObject({ maxOriginalImageBytes: UNLIMITED_FILE_BYTES });
    expect(taken.drafts).toMatchObject([
      { kind: "file", name: "holiday.heic", sizeBytes: 30 * MB, width: 4 },
      { kind: "image", name: "holiday.jpg", sizeBytes: 2 * MB },
    ]);
    // An older server gets what the picker could fit, as before.
    for (const maxUploadBytes of way === "pick" ? [50 * MB] : [null, 50 * MB]) {
      const fitted = await run(maxUploadBytes, [file("holiday.jpg", 2 * MB, "image")]);
      expect(fitted.options).toMatchObject({ maxOriginalImageBytes: 0 });
      expect(fitted.drafts).toMatchObject([{ kind: "image", name: "holiday.jpg" }]);
    }
  }
  expect(onFailure).not.toHaveBeenCalled();
});

it("gives large pictures the room before their converted copies", async () => {
  const { environmentId } = environment("large-room", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: UNLIMITED_FILE_BYTES } } },
  });
  const names = Array.from(
    { length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 },
    (_, index) => `${index}`,
  );
  const picture = (name: string, kind: string) => ({
    path: `composer-attachments/${name}`,
    name,
    mimeType: "image/jpeg",
    sizeBytes: 1,
    kind,
    width: 1,
    height: 1,
    thumbnailPath: "",
  });
  importAttachmentFiles.mockResolvedValueOnce({
    attachments: names.flatMap((name) => [
      picture(`${name}.heic`, "file"),
      picture(`${name}.jpg`, "converted"),
    ]),
    failedNames: [],
  });

  const { warnings } = await addSharedAttachmentFiles({
    key: "large-room-draft",
    environmentId,
    fileURLs: names.map((name) => `file:///tmp/${name}.heic`),
    originalNames: new Map(names.map((name) => [`${name}.heic`, `Photo ${name}.HEIC`])),
  });

  expect(warnings).toEqual([]);
  expect(readDraftAttachments("large-room-draft").map(({ name }) => name)).toEqual([
    "Photo 0.HEIC",
    "Photo 0.jpg",
    ...names.slice(1).map((name) => `Photo ${name}.HEIC`),
  ]);
});

it("holds an answer until its files are uploaded, and keeps those of a question that closed", async () => {
  const { environmentId, phaseAtom: phase } = environment<"reconnecting" | "connected", object>(
    "questions",
    "reconnecting",
    {
      environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
    },
  );
  runAttachmentUploadCycle.mockReturnValue(
    Effect.succeed({ status: "uploaded", attachmentId: "uploaded" }),
  );
  await waitForComposerDraftsLoaded();
  const ref = { environmentId, threadId: ThreadId.make("asked") };
  const threadKey = scopedThreadKey(ref);
  const request = (id: string) => ({
    requestId: RuntimeRequestId.make(id),
    questions: [{ id: "which" }, { id: "why" }],
  });
  const file = (id: string) => ({
    id,
    kind: "file" as const,
    path: `composer-attachments/${id}.txt`,
    name: `${id}.txt`,
    mimeType: "text/plain",
    sizeBytes: 1,
    width: 0,
    height: 0,
    thumbnailPath: "",
  });
  const attach = (id: string, question: string, ...names: string[]) =>
    restoreDraftAttachments(
      questionDraftKey(ref, request(id), question),
      environmentId,
      names.map(file),
    );
  const ids = (key: string) => readDraftAttachments(key).map(({ id }) => id);

  attach("open", "which", "plan");
  expect(readAnswerDrafts(ref, request("open"), {})).toEqual({
    which: { attachmentCount: 1, attachmentsBlocked: true },
    why: { attachmentCount: 0, attachmentsBlocked: false },
  });
  atoms.set(phase, "connected");
  // A finished upload is saved with its draft before it counts as one.
  await vi.waitFor(() =>
    expect(readAnswerDrafts(ref, request("open"), {}).which?.attachmentsBlocked).toBe(false),
  );
  expect(await uploadedQuestionAttachments(ref, request("open"))).toEqual({
    which: [expect.objectContaining({ type: "file", id: "uploaded", name: "plan.txt" })],
  });
  expect(readAnswerDrafts(ref, request("open"), {}).which?.attachmentsBlocked).toBe(false);

  // An option takes the place of the files, which go to the composer or keep the option away.
  restoreDraftAttachments(
    threadKey,
    environmentId,
    Array.from({ length: 100 }, (_, i) => file(`full-${i}`)),
  );
  expect(setQuestionAttachmentsAside(ref, request("open"), "which")).toBe(false);
  expect(ids(questionDraftKey(ref, request("open"), "which"))).toEqual(["plan"]);
  clearDraftAttachments(threadKey, environmentId);
  expect(setQuestionAttachmentsAside(ref, request("open"), "which")).toBe(true);
  expect(ids(threadKey)).toEqual(["plan"]);

  attach("open", "why", "kept");
  attach("stopped", "why", "unsent");
  attach("answered", "why", "sent");
  const announce = makeThreadRequestsResolvedAnnouncer(environmentId, ref.threadId);
  announce([
    { id: RuntimeRequestId.make("open"), status: "pending" },
    { id: RuntimeRequestId.make("stopped"), status: "cancelled" },
    { id: RuntimeRequestId.make("answered"), status: "resolved", answers: { why: "" } },
  ]);
  await waitForComposerDraftsLoaded();
  await Promise.resolve();
  expect(ids(threadKey)).toEqual(["plan", "unsent"]);
  expect(ids(questionDraftKey(ref, request("open"), "why"))).toEqual(["kept"]);
  expect(ids(questionDraftKey(ref, request("answered"), "why"))).toEqual([]);
});

vi.mock("../features/notifications/pushRegistration.ts", () => ({}));
const dictation = vi.hoisted(() => ({
  cancel: vi.fn(),
  getSnapshot: () => ({ ownerKey: dictation.ownerKey }),
  ownerKey: null as string | null,
}));
vi.mock("../features/voice/voiceSession.ts", () => ({ globalVoiceSession: dictation }));
vi.mock("./threads.ts", () => ({
  environmentThreadShells: {
    threadRefsAtom,
    quietThreadShellAtom: (ref: ScopedThreadRef) => threadShellAtom(scopedThreadKey(ref)),
  },
  threadEnvironment: {
    snapshotAtom: () => Atom.make(null),
    editQueuedRun: {
      run: (_: unknown, { input }: { input: EditQueuedRunInput }) =>
        Effect.sync(() => {
          saved = input;
        }),
    },
  },
  environmentThreadDetails: {
    statusAtom: () => Atom.make("live"),
    quietThreadAtom: () => Atom.make({ projection: { runs: [{ id: runId, status: "queued" }] } }),
  },
}));

const runId = RunId.make("queued");
let saved: EditQueuedRunInput | undefined;

// These need the atoms above as they load. Within a test, loading them would count toward its time.
const { beginQueuedRunEdit, composerDraftKey, installMovedThreadDrafts, saveQueuedRunEdit } =
  await import("./threadRun.ts");
const { waitForReviewCommentsLoaded } = await import("./reviewComments.ts");
const { clearThreadDrafts } = await import("./threadDrafts.ts");
const { openReply, closeReplyAtEnd, closeReply, shownDraftKey } = await import("./openReply.ts");

it("saves without the queued file and mention whose chips were deleted", async () => {
  const { environmentId } = environment("backspace", "connected", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  const ref = { environmentId, threadId: ThreadId.make("thread") };
  const file = {
    type: "file",
    id: ChatAttachmentId.make("notes"),
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
  } as const;
  const record = {
    version: 1,
    kind: "file",
    contextId: ComposerContextId.make("ctx-notes"),
    attachmentId: file.id,
    label: file.name,
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
  } as const;
  const mention = threadContextRecord({ ...ref, threadId: ThreadId.make("other") }, "Other");
  const originalText = `Summarize ${[record, mention].map(formatComposerContextReference).join(" ")}`;
  beginQueuedRunEdit(ref, {
    runId,
    messageId: MessageId.make("message"),
    originalText,
    existingAttachments: [file],
    context: { version: 1, records: [record, mention] },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    followsThreadSelection: true,
  });
  const key = composerDraftKey(ref);
  expect(readComposerDraft(key).text).toBe(originalText);
  setComposerDraftText(key, "Summarize ");
  const text = readComposerDraft(key).text.trim();
  expect(text).toBe("Summarize");
  expect(await saveQueuedRunEdit(ref, text, [], composerDraftContext(key, text))).toBeNull();
  expect(saved?.edit?.attachments).toEqual([]);
  expect(saved?.edit?.context?.records).toEqual([]);
});

it("clears all that is unsent in a deleted thread, and nothing of its neighbour", async () => {
  const { environmentId } = environment("deleted", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  await waitForComposerDraftsLoaded();
  const gone = { environmentId, threadId: ThreadId.make("gone") };
  const kept = { environmentId, threadId: ThreadId.make("gone-2") };
  const request = { requestId: RuntimeRequestId.make("open"), questions: [{ id: "why" }] };
  const keysOf = (ref: ScopedThreadRef) => [
    scopedThreadKey(ref),
    replyDraftKey(scopedThreadKey(ref), MessageId.make("asked")),
    queuedEditDraftKey(scopedThreadKey(ref), "run"),
    questionDraftKey(ref, request, "why"),
    reviewCommentDraftKey(ref),
  ];
  for (const key of [...keysOf(gone), ...keysOf(kept)]) {
    setComposerDraftText(key, `Text of ${key}`);
    await addPastedTextAttachment({ key, environmentId, text: "a long paste" });
  }
  const copied = Promise.withResolvers<unknown>();
  importAttachmentFiles.mockReturnValueOnce(copied.promise);
  const late = addPastedImages({
    key: scopedThreadKey(gone),
    environmentId,
    existingCount: 0,
    fileURLs: ["file:///tmp/picture.png"],
    providerFailed: false,
    onFailure: () => {},
  });

  // Its draft is still empty, and stays so when the recording ends after the delete.
  dictation.ownerKey = replyDraftKey(scopedThreadKey(gone), MessageId.make("dictated"));
  await clearThreadDrafts(gone);
  expect(dictation.cancel).toHaveBeenCalledWith(dictation.ownerKey);
  dictation.ownerKey = null;
  copied.resolve({ attachments: [{ ...movie, kind: "image" }], failedNames: [] });
  await late;

  const left = (ref: ScopedThreadRef) =>
    keysOf(ref).map((key) => [readComposerDraft(key).text, readDraftAttachments(key).length]);
  expect(left(gone)).toEqual(keysOf(gone).map(() => ["", 0]));
  expect(left(kept)).toEqual(keysOf(kept).map((key) => [`Text of ${key}`, 1]));
  // The files of an open review comment end with its sheet, so they are not in the saved drafts.
  await flushComposerDrafts();
  const { drafts } = JSON.parse(documents.get("composer-drafts.json")!);
  expect(drafts[reviewCommentDraftKey(kept)].attachments).toBeUndefined();
  expect(drafts[scopedThreadKey(kept)].attachments).toHaveLength(1);
});

it("goes on with a thread draft's file where the ended app stopped, and saves its upload", async () => {
  const savedDraft = () => JSON.parse(documents.get("composer-drafts.json") ?? "").drafts[key];
  const { environmentId } = resumed;
  upload.mockReset();
  let receivedBytes = 4_800 * MB;
  mint.mockImplementation(() => ({
    attachmentId: "pending-movie",
    relativeUrl: "/upload",
    receivedBytes,
  }));
  const lastPiece = Promise.withResolvers<void>();
  upload.mockImplementation(async () => {
    await lastPiece.promise;
    receivedBytes = movie.sizeBytes;
    return { status: 200, body: JSON.stringify({ receivedBytes }) };
  });

  startAttachmentUploads();
  await waitForComposerDraftsLoaded();
  atoms.set(resumed.phaseAtom, "connected");
  await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  expect(mint).toHaveBeenCalledWith(
    expect.objectContaining({ input: expect.objectContaining({ resumeKey: "movie" }) }),
  );
  // Only what the server misses: url, path, content type, offset and length.
  expect(upload.mock.calls[0]?.slice(1, 6)).toEqual([
    `http://host/upload?offset=${4_800 * MB}`,
    movie.path,
    movie.mimeType,
    4_800 * MB,
    200 * MB,
  ]);

  lastPiece.resolve();
  const uploaded = {
    ...movie,
    uploadedAttachmentId: "pending-movie",
    uploadEnvironmentId: environmentId,
  };
  await vi.waitFor(() => expect(readDraftAttachments(key)).toEqual([uploaded]));
  await vi.waitFor(() => expect(savedDraft()).toMatchObject({ attachments: [uploaded] }));
  expect(upload).toHaveBeenCalledTimes(1);

  removeDraftAttachment(key, environmentId, movie.id);
  await vi.waitFor(() => expect(savedDraft()).toBeUndefined());
});

it("binds a native file provider to its reply while the user opens a different question", async () => {
  const { environmentId } = environment("late-provider", "reconnecting", {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  });
  const threadRef = { environmentId, threadId: ThreadId.make("chat") };
  const key = scopedThreadKey(threadRef);
  const question = (id: string) =>
    questionOf({ threadRef, by: "captain", messageId: MessageId.make(id), text: "Which one?" })!;
  await waitForComposerDraftsLoaded();
  openReply(key, question("first"));
  const first = shownDraftKey(key);
  const finish = beginNativePaste({
    key: first,
    environmentId,
    existingCount: 0,
    onFailure: () => {
      throw new Error("paste failed");
    },
  });
  closeReplyAtEnd(key, () => {
    throw new Error("must wait for paste");
  });
  expect(shownDraftKey(key)).toBe(first);
  openReply(key, question("second"));
  const second = shownDraftKey(key);
  importAttachmentFiles.mockResolvedValueOnce({
    attachments: [
      {
        path: "attachments/late.png",
        name: "late.png",
        mimeType: "image/png",
        sizeBytes: 12,
        width: 1,
        height: 1,
        thumbnailPath: "",
      },
    ],
    failedNames: [],
  });
  await finish(["file:///tmp/late.png"], false);
  expect(readDraftAttachments(second)).toEqual([]);
  openReply(key, question("first"));
  expect(readDraftAttachments(shownDraftKey(key)).map((file) => file.name)).toEqual(["late.png"]);
  closeReply();
});
