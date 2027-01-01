import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { pendingThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { mergeTopicProjects, type TopicProject } from "@t3tools/client-runtime/topic-projects";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Responsibility } from "@t3tools/contracts/responsibility";
import {
  NO_TOPIC_PROJECT_NESTING,
  type TopicProjectDetail,
  type TopicProjectListItem,
} from "@t3tools/contracts/topicProject";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { TopicProjectsSidebarSection } from "../sidebar/TopicProjectsSidebarSection";
import { ScrollArea } from "../ui/scroll-area";
import { useComposerDraftStore } from "../../composerDraftStore";
import { ResponsibilityList } from "./ResponsibilitiesPanel";
import type { LoadedResponsibilities } from "./ResponsibilitySources";
import { TopicProjectKnowledgeRail } from "./TopicProjectKnowledgeRail";

const environmentId = EnvironmentId.make("local");

const summary = {
  slug: "evergreen",
  name: "Evergreen",
  summary: "",
  repos: [],
  memoryGeneralEnabled: false,
  coordinatorThreadId: null,
  threadIds: [ThreadId.make("assigned"), ThreadId.make("settled")],
  kbStats: {
    knowledgeTokens: 1_500_000,
    searchThreshold: 50_000,
    maxTokens: 2_000_000,
    useSearch: true,
    fileCount: 1,
    docCount: 1,
    reportCount: 0,
  },
  openAskCount: 0,
  reportCount: 0,
  topicCount: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const listItem: TopicProjectListItem = {
  ...summary,
  suggestedThreadIds: [ThreadId.make("suggested")],
  effectiveThreadIds: [...summary.threadIds, ThreadId.make("suggested")],
};

it("lists each project once across machines as a plain row that opens it", async () => {
  using stack = new DisposableStack();
  localStorage.removeItem("t3code:sidebar:topic-projects");
  stack.defer(() => localStorage.removeItem("t3code:sidebar:topic-projects"));
  const macEnvId = EnvironmentId.make("mac");
  const onOpenProject = vi.fn();
  const onOpenThread = vi.fn();
  const hosts = [
    { environmentId, label: "home-server", connected: true },
    { environmentId: macEnvId, label: "My MacBook Pro", connected: true },
  ];
  const section = (
    lists: Parameters<typeof mergeTopicProjects>[0],
    nesting = NO_TOPIC_PROJECT_NESTING,
  ) => (
    <TopicProjectsSidebarSection
      arrangement={{ projects: mergeTopicProjects(lists, hosts), order: {}, nesting }}
      mainHostId={lists.size === 0 ? null : environmentId}
      threads={[]}
      activeThreadKey={null}
      onNewProject={() => {}}
      onOpenProject={onOpenProject}
      onOpenThread={onOpenThread}
    />
  );
  await using screen = await render(section(new Map()));
  // A server from before projects leaves the sidebar as it was.
  await expect.element(screen.getByText("Projects")).not.toBeInTheDocument();

  await screen.rerender(
    section(
      new Map([
        [macEnvId, [{ ...listItem, icon: "🚀" }]],
        [environmentId, [listItem]],
      ]),
    ),
  );
  // The whole row is the project's name: no emoji, count or machine. Nothing is connected here.
  const rows = screen.getByRole("listitem");
  await expect.element(rows).toHaveLength(1);
  expect(rows.element().textContent).toBe("EvergreenOffline");
  const icon = (name: string) => expect.poll(() => rows.element().querySelector(`.lucide-${name}`));
  await icon("folder").toBeInTheDocument();

  // Agents give it an icon by name. One that no version has, or an image that is gone, is a folder.
  for (const [given, shown] of [
    ["gamepad-2", "gamepad-2"],
    ["no-such-icon", "folder"],
    ["chart-candlestick", "chart-candlestick"],
  ] as const) {
    await screen.rerender(section(new Map([[environmentId, [{ ...listItem, icon: given }]]])));
    await icon(shown).toBeInTheDocument();
    expect(rows.element().querySelectorAll("button svg")).toHaveLength(1);
  }

  // Clicking opens the canonical home-server copy.
  await screen.getByRole("button", { name: /^Evergreen/ }).click();
  expect(onOpenProject).toHaveBeenCalledWith(environmentId, "evergreen");
  expect(onOpenThread).not.toHaveBeenCalled();

  // Under another it can be folded away. What it waits for is in Notifications alone.
  const asks = { ...listItem, slug: "borders", name: "Borders" };
  await screen.rerender(
    section(new Map([[environmentId, [listItem, asks]]]), {
      links: { borders: { evergreen: { key: "n", at: 1 } } },
      everything: {},
    }),
  );
  await expect.element(rows).toHaveLength(2);
  await screen.getByRole("button", { name: "Hide the projects in Evergreen" }).click();
  await expect.element(rows).toHaveLength(1);

  await screen.getByRole("button", { name: "Projects", exact: true }).click();
  await expect.element(rows).not.toBeInTheDocument();
});

const chatRef = { environmentId, threadId: ThreadId.make("chat") };
const entry = (
  id: string,
  title: string,
  fields: Partial<Responsibility> = {},
): Responsibility => ({
  id,
  title,
  kind: "task",
  status: "in_progress",
  handlers: [],
  sources: [],
  history: [],
  createdAt: summary.updatedAt,
  updatedAt: summary.updatedAt,
  ...fields,
});
const source = (
  entries: ReadonlyArray<Responsibility>,
  fields: Partial<LoadedResponsibilities> = {},
): LoadedResponsibilities => ({
  project: { key: "evergreen", name: "Evergreen", slug: "evergreen", chatRef },
  entries,
  live: { environmentId, now: "2026-12-28T12:00:00.000Z", shell: () => null },
  rows: [],
  threads: {
    rows: [],
    models: new Map(),
    sharedModel: null,
    familyRead: "settled",
    busy: true,
    canOperate: true,
    open: () => "panel",
    removal: () => undefined,
  },
  links: new Map(),
  canEdit: true,
  isConnected: true,
  onlyIn: null,
  over: new Set(),
  reach: { chatRef, canOpen: () => true, scheduleThread: () => null },
  ...fields,
});
const list = (sources: ReadonlyArray<LoadedResponsibilities>, onAnswer: () => void = () => {}) => (
  <ScrollArea className="h-96 w-80">
    <ResponsibilityList
      hostRef={chatRef}
      listRef={chatRef}
      project={{ slug: "evergreen" } as TopicProject}
      sources={sources}
      onAnswer={onAnswer}
      onShowEnd={() => {}}
    />
  </ScrollArea>
);

const message = {
  messageId: MessageId.make("said"),
  threadId: chatRef.threadId,
  text: "The bracket passed its check. Shall I print it?",
  sentAt: summary.updatedAt,
  status: "in_progress" as const,
};

it("takes a click on an item to the message about it, and says nothing of what waits", async () => {
  const onAnswer = vi.fn();
  await using screen = await render(
    list(
      [
        source([
          entry("r1", "Fix the login", { note: "Under way." }),
          entry("r2", "Redesign the bird house", { message, note: "Waits for your OK." }),
        ]),
      ],
      onAnswer,
    ),
  );
  await expect.element(screen.getByRole("heading")).toHaveTextContent("2 in progress");
  await screen.getByRole("button", { name: /Redesign the bird house/ }).click();
  expect(pendingThreadMessageJump(scopedThreadKey(chatRef))).toBe("said");
  // The question is answered from its notification.
  expect(onAnswer).not.toHaveBeenCalled();
});

it("starts a message about an item the chat has nothing on, and keeps what the user wrote", async () => {
  const drafts = useComposerDraftStore.getState();
  await using screen = await render(
    list([source([entry("r1", "Order screws"), entry("r2", "Get shears")])]),
  );
  const click = async (name: RegExp) => {
    await screen.getByRole("button", { name }).click();
    return drafts.getComposerDraft(chatRef)?.prompt;
  };
  expect(await click(/Get shears/)).toBe("“Get shears”: ");
  expect(await click(/Order screws/)).toBe("“Order screws”: ");
  drafts.setPrompt(chatRef, "did they arrive?");
  expect(await click(/Get shears/)).toBe("did they arrive?");
  drafts.setPrompt(chatRef, "");
});

it("loads a long list as it scrolls, with finished items at its end", async () => {
  const entries = Array.from({ length: 300 }, (_, index) =>
    entry(`r${index + 1}`, `Item ${index + 1}`, index < 5 ? {} : { status: "done" }),
  );
  await using screen = await render(list([source(entries)]));
  const rows = () => document.querySelectorAll("[data-responsibility]").length;
  await expect.element(screen.getByText("Item 1", { exact: true })).toBeVisible();
  expect(rows()).toBeLessThan(100);
  const viewport = document.querySelector("[data-slot=scroll-area-viewport]")!;
  await expect
    .poll(
      () => {
        viewport.scrollTop = viewport.scrollHeight;
        return rows();
      },
      { timeout: 10_000 },
    )
    .toBe(300);
  await expect.element(screen.getByRole("button", { name: /more|all|Add/i })).toHaveLength(1);
});

it("asks before it stops everything, and names the project where there are several", async () => {
  const other = { key: "other", name: "Other", slug: "other", chatRef };
  await using screen = await render(
    list([
      source([entry("r1", "Fix the login")]),
      source([entry("r1", "Order paper")], { project: other }),
    ]),
  );
  const paper = screen.getByRole("button", { name: /Order paper/ });
  await expect.element(paper).toBeVisible();
  expect(paper.element().textContent).toContain("Other");
  await screen.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Stop everything…" }).click();
  await expect
    .element(page.getByRole("alertdialog", { name: "Stop everything in this project?" }))
    .toBeVisible();
});

it("shows a read-only connection memory, instructions and files without ways to change them", async () => {
  const file = (kind: "doc" | "report" | "topic", folder: string, fileName: string) => ({
    id: `${folder}/${fileName}`,
    fileName,
    kind,
    sizeBytes: 4_000,
    estimatedTokens: 1_000,
    updatedAt: summary.updatedAt,
  });
  const project: TopicProjectDetail = {
    ...summary,
    instructions: "# Evergreen\n\nBe **brief**.",
    instructionsSha256: "a",
    memory: "# Evergreen: memory\n\n## Decisions\n",
    memorySha256: "b",
    docs: [file("doc", "knowledge", "spec.md")],
    topics: [file("topic", "topics", "billing.md")],
    reports: [file("report", "reports", "audit.md")],
    keywords: [],
    autonomy: "",
  };
  const rail = (canEdit: boolean) => (
    <TopicProjectKnowledgeRail environmentId={environmentId} project={project} canEdit={canEdit} />
  );
  await using screen = await render(rail(false));
  await expect
    .element(screen.getByRole("meter", { name: "Project capacity" }))
    .toHaveAttribute("aria-valuetext", "75% of project capacity used");
  const headings = screen.getByRole("heading", { level: 2 });
  expect(headings.elements().map((heading) => heading.textContent)).toEqual([
    "Memory",
    "Instructions",
    "Files",
  ]);
  // The card is already titled, so the file's own title is left out.
  expect(screen.getByRole("button", { name: "Open instructions" }).element().textContent).toBe(
    "Be brief.",
  );
  await expect
    .element(screen.getByRole("button", { name: "Open memory" }))
    .toHaveTextContent("What chats in this project should remember will show here.");
  // Uploads and saved reports are one list; memory topics are not files.
  const files = screen.getByRole("list", { name: "Files" }).getByRole("listitem");
  expect(files.elements().map((item) => item.textContent)).toEqual(["spec.md", "audit.md"]);
  const changes = [
    screen.getByRole("button", { name: "Edit instructions" }),
    screen.getByRole("button", { name: "Edit memory" }),
    screen.getByRole("button", { name: "Add files" }),
    screen.getByRole("switch", { name: "Use account memory" }),
  ];
  for (const change of changes) await expect.element(change).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: /^Delete / })).not.toBeInTheDocument();

  await screen.rerender(rail(true));
  for (const change of changes) await expect.element(change).toBeEnabled();
  for (const name of ["Delete spec.md", "Delete audit.md"]) {
    await expect.element(screen.getByRole("button", { name })).toBeInTheDocument();
  }
});
