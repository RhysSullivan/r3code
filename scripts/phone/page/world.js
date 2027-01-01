/** One made-up machine with many projects, long names, unread marks and chats. */
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { AuthAdministrativeClientScopes } from "@t3tools/contracts/auth";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import {
  formatComposerContextReference,
  projectContextRecord,
} from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import { madeChat, planning, pumping } from "./chats";
export const ENV = EnvironmentId.make("studio");
export const HTTP = "http://phone.invalid";
export const EVENT_LOG = "made-up";
const now = Date.now();
const iso = (min) => new Date(now - min * 6e4).toISOString();
const at = (min) => DateTime.makeUnsafe(iso(min));
const claude = ProviderInstanceId.make("claudeAgent");
const workshop = ProjectId.make("workshop");
const cwd = "/home/studio/workshop";
export const names = [
  "Garden Planner",
  "Balcony",
  "Herbs",
  "Weather Station",
  "Bike Tour",
  "Route along the coast with every campsite on the way",
  "Packing",
  "Recipe Box",
  "Sunday Baking",
  "Tiny Synth",
  "Firmware",
  "Enclosure",
  "Photo Archive",
  "Book Club",
  "Language Practice",
  "Puzzle Maker",
  "Lamp",
  "Kayak",
  "Podcast",
  "Chess",
  "Sundial",
  "Quilt",
  "Museum Guide",
  "Aquarium",
  "Orchard",
  "Comics",
];
const says = {
  0: "Beds are planned until June",
  1: "Which railing planter do you like?",
  3: "New sensor sends data again",
  4: "Stage 3 is 82 km now",
  5: "OK to take the coast road?",
  7: "12 recipes scanned",
  9: "First sound at noon",
  12: "4,100 photos sorted",
};
const under = {
  1: 0,
  2: 0,
  5: 4,
  6: 4,
  8: 7,
  10: 9,
  11: 9,
};
const works = new Set([0, 3, 9]),
  /** What waits for the user, and what it wants from them. */
  asks = new Map([
    [1, "reply"],
    [5, "approve"],
    [6, "act"],
    [7, "sign_in"],
  ]),
  unread = new Set([1, 5, 3]);
/** Comics has no main chat yet, so its page starts one. */
const NO_CHAT = 25;
const captain = (i) => ThreadId.make(`captain-${i}`);
const slug = (i) => `p${i}`;
const shell = (id, title, min, more = {}) => ({
  id,
  projectId: workshop,
  title,
  providerInstanceId: claude,
  modelSelection: {
    instanceId: claude,
    model: "claude-opus-5-6",
  },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: {
    rootThreadId: id,
    parentThreadId: null,
    relationshipToParent: null,
  },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "mobile",
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: {
    id: MessageId.make(`${id}-last`),
    role: "assistant",
    text: "Done.",
    updatedAt: at(min),
  },
  latestUserMessageAt: at(min + 2),
  hasActionableProposedPlan: false,
  itemCount: 6,
  visibleItemCount: 6,
  createdAt: at(min + 5e3),
  updatedAt: at(min),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  deletedAt: null,
  lastVisitedAt: at(min - 1),
  ...more,
});
const running = (id, min) => ({
  status: "running",
  latestRunId: RunId.make(`${id}-run`),
  activeRunId: RunId.make(`${id}-run`),
  latestRunRequestedAt: at(min),
  latestRunStartedAt: at(min),
  activityRunStartedAt: at(min),
  activityRunStatus: "running",
});
const titles = [
  "Fix the drip timer",
  "Compare solar chargers for a week without a socket, with the weight of each",
  "Sort tent photos",
  "Draft the club newsletter",
  "Tune the low-pass filter",
  "Print the front panel",
  "Translate the soup recipe",
  "Plan a rainy day route",
  "Rename the camera folders",
  "Find a quieter fan",
];
export const THREAD = ThreadId.make("thread-0");
/** Chats with something beside the text box: a paused goal and a queue, a Stop without an answer, and
 * a question. */
const GOAL = 5,
  STOPPED = 6,
  ASKED = 7;
const goal = {
  objective: "Every vent on the front panel prints without support, and the lid closes flush.",
  status: "blocked",
  tokensUsed: 182_000,
  tokenBudget: 400_000,
  timeUsedSeconds: 2_460,
};
const threads = Array.from({ length: 40 }, (_, i) => {
  const id = ThreadId.make(`thread-${i}`);
  return shell(
    id,
    i < titles.length
      ? titles[i]
      : `${titles[i % titles.length]} (${Math.floor(i / titles.length) + 1})`,
    3 + i * 47,
    i === 2 || i === STOPPED || i === ASKED
      ? running(id, 4)
      : i === 1 || i === 4
        ? { lastVisitedAt: at(9e3) }
        : i === GOAL
          ? { goal }
          : i === 35
            ? { pendingBackgroundTasks: pumping }
            : i === 36
              ? {
                  creationSource: "provider",
                  lineage: {
                    rootThreadId: planning.threadId,
                    parentThreadId: planning.threadId,
                    relationshipToParent: "subagent",
                  },
                }
              : {},
  );
});
const captains = names.map((name, i) =>
  shell(captain(i), name, 2 + i * 13, {
    captain: {
      promotedAt: iso(9e3),
      ...(says[i] ? { status: says[i] } : {}),
    },
    ...(works.has(i) ? running(captain(i), i + 2) : {}),
    ...(unread.has(i) ? { lastVisitedAt: at(9e3) } : {}),
    ...(asks.has(i)
      ? {
          userNotification: {
            id: "w1",
            at: iso(3 + i * 47),
            waits: true,
            open: 1,
            needs: [{ messageId: MessageId.make(`${captain(i)}-w1`), kind: asks.get(i) }],
          },
        }
      : {}),
  }),
);
const groupNames = [
  "Sensor names for everyone",
  "Who tests the enclosure",
  "One recipe format",
  "Shared photo tags",
];
const group = (i) => ThreadId.make(`group:${i}`);
const groups = groupNames.map((name, i) =>
  shell(group(i), name, 6 + i * 31, {
    agentGroup: true,
    ...(i === 3 ? { settledOverride: "settled", settledAt: at(99) } : {}),
    ...(i === 1
      ? {
          userMentionedAt: iso(37),
          lastVisitedAt: at(9e3),
        }
      : {}),
  }),
);
export const shellSnapshot = {
  schemaVersion: 1,
  snapshotSequence: 1,
  projects: [
    {
      id: workshop,
      title: "workshop",
      workspaceRoot: cwd,
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: iso(9e4),
      updatedAt: iso(10),
    },
  ],
  threads: [...captains.toSpliced(NO_CHAT, 1), ...threads, ...groups],
  archivedThreads: [],
};
// ── Projects, notifications, group chats
const link = (parent, n) => ({
  [slug(parent)]: {
    key: "bcdefgh"[n % 7],
    at: 1,
  },
});
const icons = {
  0: "sprout",
  3: "cloud-sun",
  4: "bike",
  7: "shape:0 0 24 24;evenodd:M4 3h13a3 3 0 0 1 3 3v15H6a2 2 0 0 1-2-2zM8 7v2h8V7z",
  9: "audio-waveform",
};
const work = (n, title, status, min, more = {}) => ({
  id: `r${n}`,
  title,
  kind: "task",
  status,
  handlers: [{ type: "captain" }],
  updatedAt: iso(min),
  createdAt: iso(min + 600),
  sources: [
    {
      messageId: MessageId.make("captain-0-4"),
      threadId: captain(0),
      text: "Please plan the beds, and find a planter for the railing.",
      sentAt: iso(min + 600),
    },
  ],
  history: [{ at: iso(min + 600), by: "captain", type: "added" }],
  ...more,
});
export const responsibilities = [
  work(1, "Plan the beds until June", "in_progress", 4, {
    note: "The south wall is done, the shady corner is next.",
    handlers: [
      { type: "thread", threadId: ThreadId.make("thread-2"), title: "Sort tent photos" },
      { type: "captain" },
    ],
  }),
  work(2, "Find a narrow planter for the railing, without a drill", "not_picked_up", 9),
  work(3, "Water twice a week", "in_progress", 300, { kind: "recurring" }),
  work(4, "Order the seeds for spring", "not_started", 700),
  work(5, "Measure the balcony", "done", 2e3, { closedAt: iso(2e3) }),
  work(6, "Compare automatic watering", "dropped", 3e3, { closedAt: iso(3e3) }),
];
const brief = ({ id, title, kind, status, handlers, updatedAt }) => ({
  id,
  title,
  kind,
  status,
  handlers,
  updatedAt,
});
const project = (i) => ({
  slug: slug(i),
  name: names[i],
  summary: i === 0 ? "What grows where, and when it needs water" : "",
  ...(icons[i] ? { icon: icons[i] } : {}),
  repos: [],
  memoryGeneralEnabled: true,
  coordinatorThreadId: i === NO_CHAT ? null : captain(i),
  threadIds: i === 0 ? [THREAD] : [],
  suggestedThreadIds: [],
  effectiveThreadIds: i === 0 ? [THREAD] : [],
  kbStats: {
    knowledgeTokens: 0,
    searchThreshold: 5e4,
    maxTokens: 2e6,
    useSearch: false,
    fileCount: 0,
    docCount: 0,
    reportCount: 0,
  },
  openAskCount: 0,
  reportCount: 0,
  topicCount: 0,
  createdAt: iso(9e4),
  updatedAt: iso(2 + i * 13),
  workDone: {
    count: 2,
    latestAt: iso(3 + i * 47),
    seenAt: iso(unread.has(i) ? 9e3 : 1),
  },
  activity: {
    snoozed: [],
    settledCount: 1,
  },
  responsibilities:
    i === 0
      ? { closedCount: 2, open: responsibilities.slice(0, 4).map(brief) }
      : { closedCount: 0, open: [] },
});
const doc = (fileName, kind, sizeBytes, min) => ({
  id: `${kind}/${fileName}`,
  fileName,
  kind,
  sizeBytes,
  estimatedTokens: Math.ceil(sizeBytes / 4),
  updatedAt: iso(min),
});
export const projectDetail = (slugName) => {
  const {
    suggestedThreadIds: _,
    effectiveThreadIds: __,
    ...summary
  } = topicProjects.projects.find((item) => item.slug === slugName);
  const isFull = slugName === slug(0);
  const docs = isFull
    ? [
        doc("what-grows-on-a-north-facing-balcony-and-how-much-light-it-needs.md", "doc", 48e3, 90),
        doc("planters.csv", "doc", 2100, 400),
      ]
    : [];
  return {
    ...summary,
    kbStats: { ...summary.kbStats, docCount: docs.length, knowledgeTokens: isFull ? 12_525 : 0 },
    instructions: isFull ? "Answer in centimetres. Prefer plants that bees like." : "",
    instructionsSha256: "a",
    memory: isFull ? "The south wall gets sun from 11 to 17.\nNo drilling into the railing." : "",
    memorySha256: "b",
    docs,
    topics: isFull ? [doc("watering.md", "topic", 900, 70)] : [],
    reports: isFull ? [doc("2026-12-planter-comparison.md", "report", 5200, 30)] : [],
    keywords: [],
    autonomy: "",
  };
};
export const projectDoc = (slugName, kind, fileName) => {
  const { docs, topics, reports } = projectDetail(slugName);
  return {
    ...[...docs, ...topics, ...reports].find((d) => d.kind === kind && d.fileName === fileName),
    content:
      "# Planters\n\n- The narrow one holds **6 pots**\n- It needs no drill\n\nMeasured on the balcony.",
    sha256: "c",
  };
};
export const topicProjects = {
  projects: names.map((_, i) => project(i)),
  order: {},
  nesting: {
    links: Object.fromEntries(
      Object.entries(under).map(([child, parent], n) => [slug(Number(child)), link(parent, n)]),
    ),
    everything: {},
  },
};
export const createProject = ({ name, summary = "" }) => {
  const made = { ...project(names.length), name, summary, coordinatorThreadId: null };
  topicProjects.projects.push({ ...made, slug: `p${topicProjects.projects.length}` });
  return projectDetail(topicProjects.projects.at(-1).slug);
};
export const updateProject = (slugName, change) => {
  Object.assign(
    topicProjects.projects.find((item) => item.slug === slugName),
    change,
  );
  return projectDetail(slugName);
};
/** What one of the messages below shows. */
const herbs =
  "\n\n![The herbs](data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2MCA0MCI+PHJlY3Qgd2lkdGg9IjYwIiBoZWlnaHQ9IjQwIiBmaWxsPSIjY2ZlOGM0Ii8+PGNpcmNsZSBjeD0iMjAiIGN5PSIyMiIgcj0iMTEiIGZpbGw9IiMzZjhmNGQiLz48Y2lyY2xlIGN4PSI0MCIgY3k9IjIwIiByPSIxMyIgZmlsbD0iIzVmYWU1YSIvPjxyZWN0IHk9IjMyIiB3aWR0aD0iNjAiIGhlaWdodD0iOCIgZmlsbD0iI2E5NzEzZiIvPjwvc3ZnPg==)";
const news = [
  "The beds are planned until June",
  "Which railing planter do you like?",
  "Your herbs can move out in April",
  "The weather station sends data again",
  "Stage 3 is shorter now",
  "OK to take the coast road?",
  "The tent needs a new pole before Friday",
  "The recipe site signed me out",
];
export const workDone = (slugName, list) => {
  const i = Number(slugName.slice(1));
  return {
    entries:
      list === "settled" || !news[i]
        ? []
        : [
            {
              id: "w1",
              threadId: captain(i),
              title: news[i],
              items: [
                said(
                  captain(i),
                  `${captain(i)}-w1`,
                  `${news[i]}. ${prose[i % prose.length]}${i === 2 ? herbs : ""}`,
                  3 + i * 47,
                  0,
                  "w1",
                ),
              ],
              createdAt: iso(3 + i * 47),
              updatedAt: iso(3 + i * 47),
              ...(asks.has(i) ? { waits: true, needs: asks.get(i) } : {}),
              ...(answers[i] ? answered(captain(i), i) : {}),
            },
          ],
  };
};
const members = [0, 1, 2].map((i) => ({
  threadId: captain(i),
  handle: ["garden-planner", "weather-station", "tiny-synth"][i],
}));
export const agentGroups = {
  groups: groupNames.map((name, i) => ({
    threadId: group(i),
    name,
    purpose: "",
    private: i === 2,
    createdAt: iso(900),
    lastPostAt: iso(6 + i * 31),
    lastPost: {
      from: ["weather-station", "tiny-synth", "recipe-box", "photo-archive"][i],
      text: [
        "We all use degrees Celsius from today.",
        "@user the lid fits, may I print the last one?",
        "Grams first, cups in brackets.",
        "Places before people.",
      ][i],
    },
    closed: i === 3,
    members: i === 0 ? members : [],
  })),
};
export const mentions = {
  mentions: [],
  settledCount: 0,
};
// ── A chat
const prose = [
  "Tomatoes go along the south wall, and the herbs move to the balcony in April, once the nights stay above 8 °C.",
  "I compared four of them. The narrow one holds 6 pots and needs no drill.",
  "It lost the network after the storm. I changed the channel and it has answered every minute since.",
];
const base = (thread, id, min, ordinal) => ({
  id: TurnItemId.make(id),
  threadId: thread,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed",
  title: null,
  startedAt: at(min),
  completedAt: at(min),
  updatedAt: at(min),
});
const row = (item, position) => ({
  position,
  visibility: "local",
  sourceThreadId: item.threadId,
  sourceItemId: item.id,
  item,
});
/** An agent's words. A project's captain reaches the user through a tool, everybody else writes them. */
const said = (thread, id, text, min, n, workDoneId) =>
  thread.startsWith("captain-")
    ? row(
        {
          ...base(thread, id, min, n),
          type: "dynamic_tool",
          toolName: "mcp__t3-code__message_user",
          input: { message: text },
          output: {
            sentMessage: text,
            ...(workDoneId ? { workDoneId } : {}),
          },
        },
        n,
      )
    : row(
        {
          ...base(thread, id, min, n),
          type: "assistant_message",
          messageId: MessageId.make(id),
          text,
          streaming: false,
        },
        n,
      );
const BALCONY = projectContextRecord({
  environmentId: ENV,
  slug: "p1",
  name: "Balcony",
  mainThreadId: ThreadId.make("captain-1"),
});
const asked = (thread, id, text, min, n) =>
  row(
    {
      ...base(thread, id, min, n),
      type: "user_message",
      createdBy: "user",
      creationSource: "mobile",
      messageId: MessageId.make(id),
      inputIntent: "turn_start",
      text,
      attachments: [],
      ...(text.includes(BALCONY.contextId) ? { context: { version: 1, records: [BALCONY] } } : {}),
    },
    n,
  );
/** What the user wrote about one of these, and what the agent answered, in one line and in full. */
const answers = {
  0: [
    "And what goes in the shady corner?",
    "Ferns and hostas suit the shady corner",
    "Two of each fit. Both like it cool, so they need no water before noon.",
  ],
  3: [
    "Will it hold through the next storm?",
    "The station should survive the next storm",
    "It now switches the channel by itself. I took the network away for 10 minutes, and it came back.",
  ],
};
const answered = (thread, i) => {
  const [wrote, title, text] = answers[i];
  const items = [
    said(thread, `${thread}-w1`, `${news[i]}. ${prose[i % prose.length]}`, 40, 0, "w1"),
    asked(thread, `${thread}-r1`, wrote, 5, 1),
    said(thread, `${thread}-a1`, text, 3, 2),
  ];
  return {
    items,
    title,
    answer: { itemId: items[2].item.id, replyId: items[1].item.id },
  };
};
/** Text, a list, code, a table and a long word, as agents write them. */
const talk = [
  ["u", "Can you plan the beds until June?"],
  [
    "a",
    `Done. ${prose[0]}\n\n**What changes**\n\n- Bed 1 gets compost first\n- Bed 2 rests until March\n- The drip timer runs at 6:00 and 21:00`,
  ],
  ["u", "Which seeds do I still need, and when do they go in?"],
  [
    "a",
    'Three kinds. The rest is in the box on the shelf.\n\n| Bed | Seeds | Sow |\n| --- | --- | --- |\n| 1 | Tomatoes | April 20 |\n| 2 | Carrots | March 5 |\n| 3 | Climbing beans | May 2 |\n\n```ts\nconst beds = plan({ from: "2027-02-01", to: "2027-06-30", southWall: ["tomatoes", "peppers"] });\nconsole.log(beds.map((bed) => bed.name).join(", "));\n```\n\nThe plan is in `garden/beds-2027-spring-and-early-summer.md`.',
  ],
  ["u", `Great, and the ${formatComposerContextReference(BALCONY)}?`],
  ["a", `${prose[1]} I put a photo of each in the plan, with the prices of today.`],
];
/** What stands in a group chat: agents by number, and the user. */
const groupTalk = [
  [1, "The new sensor reports degrees Celsius. @garden-planner do you still read Fahrenheit?"],
  [0, "I did until yesterday. From today **both** of us use Celsius:\n\n- beds\n- balcony"],
  [null, "Good. @tiny-synth please do the same for the case temperature."],
  [2, "Done, it now says 31 °C."],
];
const groupItems = (thread) =>
  groupTalk.map(([by, text], n) => {
    const { item } = asked(
      thread,
      `${by === null ? "" : "message:group-post:"}${thread}-${n}`,
      text,
      40 - n * 9,
      n,
    );
    return row(
      by === null ? item : { ...item, createdBy: "agent", senderThreadId: captain(by) },
      n,
    );
  });
const run = (thread, status, ordinal, more = {}) => ({
  id: RunId.make(ordinal === 1 ? `${thread}-run` : `${thread}-run${ordinal}`),
  threadId: thread,
  ordinal,
  providerInstanceId: claude,
  modelSelection: { instanceId: claude, model: "claude-opus-5-6" },
  providerThreadId: null,
  userMessageId: MessageId.make(`${thread}-q${ordinal}`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: at(4),
  startedAt: status === "queued" ? null : at(4),
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
  ...more,
});
/** What a chat has besides its messages. */
const beside = (thread, n) => {
  if (thread === `thread-${GOAL}`) {
    const queued = ["Then print the lid", "And weigh both parts"].map((text, i) => ({
      run: run(thread, "queued", i + 2, { queuePosition: i + 1, queueHeld: true }),
      message: asked(thread, `${thread}-q${i + 2}`, text, 3 - i, n + i).item,
    }));
    return {
      runs: queued.map((entry) => entry.run),
      messages: queued.map(({ run, message }) => ({
        createdBy: "user",
        creationSource: "mobile",
        id: message.messageId,
        threadId: thread,
        runId: run.id,
        nodeId: null,
        role: "user",
        text: message.text,
        attachments: [],
        streaming: false,
        createdAt: at(3),
        updatedAt: at(3),
      })),
    };
  }
  if (thread === `thread-${ASKED}`) {
    const requestId = RuntimeRequestId.make(`${thread}-question`);
    const question = {
      ...base(thread, `${thread}-question-item`, 2, n),
      runId: RunId.make(`${thread}-run`),
      status: "running",
      completedAt: null,
      type: "user_input_request",
      requestId,
      questions: [
        {
          id: "panel",
          header: "Front panel",
          question: "Which front panel do you want to print first?",
          options: [
            { label: "The one with round vents", description: "Prints in two hours" },
            { label: "The one with slots", description: "Stiffer, and one hour longer" },
          ],
        },
      ],
    };
    const request = {
      id: requestId,
      nodeId: NodeId.make(`${thread}-question-node`),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: at(2),
      resolvedAt: null,
    };
    return { runs: [run(thread, "running", 1)], runtimeRequests: [request], stop: question };
  }
  if (thread === planning.threadId) return { subagents: [{ ...planning, updatedAt: at(1) }] };
  if (thread === planning.childThreadId) {
    const script = {
      createdBy: "agent",
      creationSource: "provider",
      id: MessageId.make(`${thread}-m0`),
      threadId: thread,
      runId: null,
      nodeId: null,
      role: "user",
      text: planning.prompt,
      workflowScript: true,
      attachments: [],
      streaming: false,
      createdAt: at(30),
      updatedAt: at(30),
    };
    return { messages: [script] };
  }
  if (thread !== `thread-${STOPPED}`) return {};
  const stop = {
    ...base(thread, `${thread}-stop`, 2, n),
    runId: RunId.make(`${thread}-run`),
    status: "running",
    completedAt: null,
    type: "run_interrupt_request",
    unresponsiveAt: at(1),
    message: "Stop",
  };
  return { runs: [run(thread, "running", 1)], stop };
};
const visit = (id) => shellSnapshot.threads.find((t) => t.id === id);
export const projection = (thread) => {
  const s = visit(thread);
  if (!s) return null;
  const min = 30;
  const made = s.agentGroup ? groupItems(thread) : madeChat(thread, { base, row, said, asked });
  const items =
    made ??
    Array.from({ length: 4 }, (_, r) =>
      talk.map(([who, text], i) => {
        const n = r * talk.length + i;
        const id = `${thread}-m${n}`;
        const t = min + (24 - n) * 9;
        return who === "u" ? asked(thread, id, text, t, n) : said(thread, id, text, t, n);
      }),
    ).flat();
  // What its notification leads to.
  const told = captains.some(({ id }) => id === thread)
    ? workDone(thread.replace("captain-", "p")).entries.flatMap((entry) => entry.items)
    : [];
  for (const { item } of told) {
    const ordinal = items.length;
    items.push(row({ ...item, ordinal }, ordinal));
  }
  const { stop, ...more } = beside(thread, items.length);
  const {
    latestVisibleMessage: _a,
    latestUserMessageAt: _b,
    pendingRuntimeRequest: _c,
    itemCount: _d,
    visibleItemCount: _e,
    status: _f,
    latestRunId: _g,
    activeRunId: _h,
    hasActionableProposedPlan: _i,
    latestRunRequestedAt: _j,
    latestRunStartedAt: _k,
    activityRunStartedAt: _l,
    activityRunStatus: _m,
    ...rest
  } = s;
  return {
    thread: {
      ...rest,
      lastVisitedAt: rest.lastVisitedAt ?? null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [...items.map((i) => i.item), ...(stop ? [stop] : [])],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: items,
    updatedAt: at(1),
    ...more,
  };
};
export const descriptor = {
  environmentId: ENV,
  label: "studio",
  platform: {
    os: "linux",
    arch: "x64",
  },
  serverVersion: "99.0.0",
  orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
  alwaysOn: true,
  capabilities: {
    repositoryIdentity: true,
    connectionProbe: true,
    attachmentUploads: true,
    fileAttachments: { maxUploadBytes: 100 * 1024 * 1024 },
    topicProjectChanges: true,
    topicProjectMentions: true,
    chatNotifications: true,
    threadSettlement: true,
    threadSnooze: true,
    threadForceStop: true,
    sideChats: true,
    pullRequests: true,
    issues: true,
    hiddenStepContent: true,
    commandOutputStreaming: true,
  },
};
const model = (slug, name, optionDescriptors) => ({
  slug,
  name,
  isCustom: false,
  capabilities: optionDescriptors ? { optionDescriptors } : null,
});
const reasoning = {
  id: "effort",
  label: "Reasoning",
  type: "select",
  options: [
    { id: "low", label: "Low" },
    { id: "high", label: "High", isDefault: true },
    { id: "max", label: "Max" },
    { id: "ultrathink", label: "Ultrathink" },
  ],
  promptInjectedValues: ["ultrathink"],
};
export const config = () => ({
  environment: descriptor,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3",
  },
  cwd,
  keybindingsConfigPath: "/home/studio/keybindings.json",
  keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
  issues: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/tmp",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    agentGroupsEnabled: true,
    favorites: [
      { provider: "claudeAgent", model: "claude-opus-5-6" },
      { provider: "claudeAgent", model: "claude-sonnet-5-6" },
      { provider: "codex", model: "gpt-6.3-astra" },
    ],
  },
  serverTime: new Date().toISOString(),
  providers: [
    {
      instanceId: claude,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: "3.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: iso(5),
      models: [
        model("claude-opus-5-6", "Claude Opus 5.6", [reasoning]),
        model("claude-sonnet-5-6", "Claude Sonnet 5.6"),
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: iso(5),
      models: [model("gpt-6.3-astra", "GPT-6.3 Astra")],
      slashCommands: [],
      skills: [],
    },
  ],
});
const auth = {
  policy: "remote-reachable",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["bearer-access-token"],
  sessionCookieName: "t3",
};
export const session = {
  authenticated: true,
  auth,
  scopes: [...AuthAdministrativeClientScopes],
  permissions: [...AuthAdministrativeClientScopes],
  sessionMethod: "bearer-access-token",
};
export const notifications = {
  entries: [],
  cards: [],
  chats: [],
  settledCount: 0,
};

const schedule = (id, title, minutes, run, check) => ({
  id: `schedule-${id}`,
  title,
  prompt: "Tell me when something needs an answer.",
  enabled: true,
  schedule: { type: "interval", everyMs: minutes * 6e4, promptFromScript: true },
  gateScript: "check",
  projectId: shellSnapshot.projects[0].id,
  threadId: null,
  threadMode: "new_thread",
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: iso(9000),
  updatedAt: iso(300),
  nextRunAt: iso(-45),
  runCount: 3,
  lastRunError: null,
  ...run,
  scriptUse: {
    lastWokeAt: run.lastRunAt,
    wakesToday: 1,
    wakesPerDay: 48,
    questionsToday: 0,
    questionsPerDay: 200,
    ...check,
  },
});
const refused = { lastRunStatus: "failed", lastRunError: "Connection refused" };
/** A check says more than its last run: nothing new since, still to be sent, or broken itself. */
export const schedules = {
  timeZone: "America/Los_Angeles",
  tasks: [
    schedule(
      "seeds",
      "Watch the seed order",
      720,
      { ...refused, lastRunAt: iso(2900) },
      { lastCheckedAt: iso(20), lastCheckResult: "nothing_new" },
    ),
    schedule(
      "frost",
      "Watch for frost",
      60,
      { ...refused, lastRunAt: iso(20) },
      { lastCheckedAt: iso(20), lastCheckResult: "news", retryAt: iso(-20) },
    ),
    schedule(
      "pump",
      "Watch the pump",
      30,
      {
        lastRunStatus: "failed",
        lastRunAt: iso(60),
        lastRunError: "Gate script exited with code 2. An agent was told to fix it.",
      },
      {
        lastCheckedAt: iso(10),
        lastCheckResult: "failed",
        lastCheckError: "Gate script exited with code 2.",
      },
    ),
  ],
};
