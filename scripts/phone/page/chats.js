/** Chats with one kind of content each: pictures, files, tools, folded parts, and a captain's threads. */
import { NodeId, RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

const words = (n) =>
  Array.from(
    { length: n },
    (_, i) =>
      `${i + 1}. Bed ${(i % 6) + 1}: loosen the soil, add two buckets of compost, and water it before noon.`,
  ).join("\n");

const picture = (name, size = "1200x900") => `/home/studio/workshop/photos/${name}-${size}.png`;
const image = (id, name) => ({
  type: "image",
  id,
  name: name ?? `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 482_113,
});
const file = (id, name, mimeType, sizeBytes = 1_840_000) => ({
  type: "file",
  id,
  name,
  mimeType,
  sizeBytes,
});

const mediaRows = [
  ["u", "Show me the three planters side by side."],
  [
    "a",
    `Here they are, each for 6 pots.\n\n![Narrow planter, 24 €](${picture("narrow")}) ![Wide planter, 31 €](${picture("wide", "900x1200")}) ![Hanging planter with a long name](${picture("hanging")})\n\nThe narrow one needs no drill.`,
  ],
  ["u", "And before and after?"],
  [
    "a",
    `![Before](${picture("before")}) ![After](${picture("after")})\n\nAnd one alone:\n\n![The balcony from the street](${picture("street", "1600x900")})`,
  ],
  ["u", "How does it look when it moves?"],
  ["a", `![Photo](${picture("still")}) ![The clip](/home/studio/workshop/clips/wind.mp4)`],
];

const files = [
  [
    "u",
    "Two photos and the plan.",
    {
      attachments: [
        image("shot-a-1200x900"),
        image("shot-b-900x1200"),
        file("plan", "balcony-plan-for-spring.pdf", "application/pdf"),
      ],
    },
  ],
  [
    "a",
    "The picture, the clip, your recording and the list are here.",
    {
      attachments: [
        image("answer-1200x900"),
        file("clip", "wind-test.mp4", "video/mp4", 9_300_000),
        file("sound", "rain-on-the-roof.m4a", "audio/mp4", 640_000),
        file("list", "shopping-list.csv", "text/csv", 2_300),
      ],
    },
  ],
  [
    "u",
    "",
    { attachments: [file("voice", "recording-1798700000000-42000ms.m4a", "audio/mp4", 310_000)] },
  ],
];

const parts = [
  ["u", words(24)],
  [
    "a",
    `The water each bed needs is $w = a \\cdot 4.5$ liters.\n\n\`\`\`math\n\\sum_{i=1}^{6} a_i \\cdot 4.5 = 81\n\`\`\`\n\n<details>\n<summary>What I measured</summary>\n\nBed 1 is **3 m²**, bed 2 is 2 m².\n\n- South wall: dry\n- Shade: damp\n\n</details>\n\n\`\`\`mermaid\nflowchart LR\n  A[Rain barrel] --> B[Pump]\n  B --> C[Beds]\n\`\`\`\n\nThat is all.`,
  ],
];

/** One language that the renderer colors itself, and two that it does not. */
const code = [
  [
    "u",
    "Which beds are dry?\n\n```sql\nselect name, liters from beds where dry order by liters desc;\n```",
  ],
  [
    "a",
    'This asks the pump:\n\n```ts\nconst dry = beds.filter((bed) => bed.dry);\n```\n\nOn the phone it is:\n\n```swift\nlet dry = beds.filter(\\.isDry).sorted { $0.liters > $1.liters }.map { bed in "\\(bed.name): \\(bed.liters) liters" }\nprint(dry)\n```\n\nThe south wall is dry.',
  ],
];

const mentions = [
  [
    "u",
    "Look at [Pump log](t3-context://v1/terminal/ctx-term) and [beds.ts L4-9](t3-context://v1/review-comment/ctx-review), then tell [Sort tent photos](t3-context://v1/thread/ctx-thread).",
    {
      context: {
        version: 1,
        records: [
          {
            version: 1,
            contextId: "ctx-term",
            kind: "terminal",
            label: "Pump log",
            terminalId: "t1",
            terminalLabel: "Pump log",
            lineStart: 4,
            lineEnd: 6,
            text: "pump on 06:00\npump off 06:12\n42 liters",
          },
          {
            version: 1,
            contextId: "ctx-review",
            kind: "review-comment",
            label: "beds.ts L4-9",
            sectionId: "s1",
            sectionTitle: "beds.ts",
            filePath: "garden/beds.ts",
            startIndex: 4,
            endIndex: 9,
            rangeLabel: "L4-9",
            text: "Is bed 2 missing here?",
            diff: "@@ -4,2 +4,3 @@\n bed(1)\n+bed(3)\n",
          },
          {
            version: 1,
            contextId: "ctx-thread",
            kind: "thread",
            label: "Sort tent photos",
            environmentId: "studio",
            threadId: "thread-2",
            title: "Sort tent photos",
          },
        ],
      },
    },
  ],
  [
    "a",
    "I told [Sort tent photos](t3code://threads/studio/thread-2) and [Tiny Synth](t3code://threads/studio/captain-9). Bed 2 is in `garden/beds.ts:12` now, see [beds.ts](/home/studio/workshop/garden/beds.ts:12).",
  ],
];

const claude = ProviderInstanceId.make("claudeAgent");

const pump =
  "for bed in 1 2 3; do\n  node garden/pump.mjs --bed $bed --minutes 12\ndone\necho finished\nnode garden/report.mjs";
/** What thread-35 still runs after its answer. */
export const pumping = [
  { kind: "command", taskId: "pump", itemId: TurnItemId.make("thread-35-pump"), command: pump },
];

const workflow = `export const meta = {
  name: "plan-the-beds",
  phases: [{ title: "Measure" }, { title: "Plan" }],
};

const beds = ["south wall", "railing"];
const sizes = await parallel(
  beds.map((bed) => () => agent(\`Measure the \${bed}\`, { phase: "Measure" })),
);
// One plan for all beds, so nothing is planted twice.
return agent(\`Plan the beds: \${JSON.stringify(sizes)}\`, { phase: "Plan" });`;

/** A row of thread-35's, whose own thread is thread-36: the plan above and who works on it. */
export const planning = {
  id: NodeId.make("thread-36-node"),
  threadId: ThreadId.make("thread-35"),
  runId: null,
  parentNodeId: NodeId.make("thread-35-node"),
  origin: "provider_native",
  createdBy: "agent",
  driver: ProviderDriverKind.make("claudeAgent"),
  providerInstanceId: claude,
  providerThreadId: null,
  childThreadId: ThreadId.make("thread-36"),
  nativeTaskRef: null,
  prompt: workflow,
  title: "Measures every bed, then plans what grows where",
  model: "claude-opus-5-6",
  status: "completed",
  result: null,
  startedAt: null,
  completedAt: null,
  workflow: {
    name: "plan-the-beds",
    phases: [
      { index: 0, title: "Measure" },
      { index: 1, title: "Plan" },
    ],
    agents: [
      { index: 0, label: "South wall", phaseIndex: 0, state: "completed", result: "3.2 by 0.6 m" },
      { index: 1, label: "Railing", phaseIndex: 0, state: "failed", result: "No tape measure" },
      { index: 2, label: "All beds", phaseIndex: 1, state: "completed", result: "Beans go south" },
    ].map((agent) => ({
      ...agent,
      childThreadId: ThreadId.make(`thread-${37 + agent.index}`),
      model: "claude-opus-5-6",
      effort: "high",
    })),
  },
};

/** What the chats of this file hold, by thread. `tools` gives the row builders of world.js. */
export function madeChat(thread, { base, row, said, asked }) {
  const chat = {
    "thread-30": mediaRows,
    "thread-31": files,
    "thread-33": parts,
    "thread-34": mentions,
    "thread-29": code,
  }[thread];
  const min = (n) => 30 - n;
  if (chat)
    return chat.map(([who, text, more], n) => {
      const made = (who === "u" ? asked : said)(thread, `${thread}-m${n}`, text, min(n), n);
      return { ...made, item: { ...made.item, ...more } };
    });
  const tool = (n, id, item) => row({ ...base(thread, `${thread}-${id}`, min(n), n), ...item }, n);
  if (thread === "thread-32")
    return [
      asked(thread, `${thread}-m0`, "Check the pump and show me the panel.", min(0), 0),
      tool(1, "command", {
        type: "command_execution",
        input: "node garden/pump.mjs --minutes 12 | tee pump.log",
        output: `\u001b[32m✓\u001b[0m pump on 06:00\n${Array.from({ length: 30 }, (_, i) => `minute ${i + 1}: ${(3.5 * (i + 1)).toFixed(1)} liters`).join("\n")}\n\u001b[33mwarning\u001b[0m filter is old`,
        exitCode: 1,
        outputIndicatesFailure: true,
      }),
      tool(2, "json", {
        type: "dynamic_tool",
        toolName: "mcp__garden__read_beds",
        input: { month: "March", beds: [1, 2] },
        outputOmitted: true,
        output: { beds: [{ name: "South wall", liters: 13.5, dry: true }], total: 81 },
      }),
      tool(3, "image", {
        type: "dynamic_tool",
        toolName: "view_image",
        viewedImagePath: picture("panel"),
        viewedImageDimensions: { width: 1200, height: 900 },
        input: { path: picture("panel") },
      }),
      tool(4, "snapshot", {
        type: "dynamic_tool",
        toolName: "mcp__garden__camera",
        input: { bed: "South wall" },
        outputOmitted: true,
        output: {
          content: [
            { type: "image", data: "bWFkZSB1cA==", mimeType: "image/png" },
            { type: "text", text: "Taken at noon." },
          ],
        },
      }),
      tool(5, "question", {
        type: "user_input_request",
        requestId: RuntimeRequestId.make("question-1"),
        questions: [
          {
            id: "q1",
            header: "Panel",
            question: "Which panel should I print?",
            options: [
              { label: "The blue one", description: "Fits the case" },
              { label: "The green one", description: "Is wider" },
            ],
          },
        ],
        questionAnswer: {
          requestId: "question-1",
          answers: { q1: "The blue one" },
          attachmentsByQuestionId: {
            q1: [
              image("answer-photo-1200x900", "panel-photo.png"),
              file("measures", "measures.pdf", "application/pdf"),
            ],
          },
        },
      }),
      said(thread, `${thread}-m6`, "The pump runs. Its filter is old.", min(6), 6),
    ];
  if (thread === "thread-35")
    return [
      asked(thread, `${thread}-m0`, "Water the beds and tell me when they are done.", min(0), 0),
      tool(1, "pump", {
        type: "command_execution",
        input: pump,
        output: `\u001b[32m✓\u001b[0m pump on 06:00\n${Array.from({ length: 30 }, (_, i) => `minute ${i + 1}`).join("\n")}`,
        status: "running",
      }),
      said(thread, `${thread}-m2`, "The pump runs in the background.", min(2), 2),
    ];
  if (thread === "thread-36") {
    const script = asked(thread, `${thread}-m0`, workflow, min(0), 0);
    Object.assign(script.item, { workflowScript: true });
    return [script, said(thread, `${thread}-m1`, "The beds are planned.", min(2), 1)];
  }
  if (thread === "captain-20") {
    const child = (n, i, title, status) =>
      tool(n, `child-${i}`, {
        type: "subagent",
        subagentId: NodeId.make(`thread-${i}`),
        origin: "app_owned",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: claude,
        childThreadId: ThreadId.make(`thread-${i}`),
        prompt: "Do it.",
        result: null,
        title,
        status,
      });
    const message = (n, id, text, page) => {
      const made = said(thread, `${thread}-${id}`, text, min(n), n);
      if (page) Object.assign(made.item.output, { htmlRender: page });
      return made;
    };
    return [
      asked(thread, `${thread}-m0`, "What does the sky look like this week?", min(0), 0),
      message(1, "m1", "Clear on Tuesday and Friday. The page has every hour.", {
        attachmentId: "sky-page",
        title: "The sky this week",
        height: 180,
      }),
      asked(thread, `${thread}-m2`, "Print the holder and sort the photos.", min(2), 2),
      child(3, 2, "Sort tent photos", "running"),
      child(4, 5, "Print the front panel", "completed"),
      child(5, 9, "Find a quieter fan", "failed"),
      message(6, "m6", "Three threads are on it."),
    ];
  }
  return null;
}

/** Pictures are drawn by the browser that opens the page, in the size their name ends in. */
export function madeAsset(resource) {
  const name =
    resource._tag === "attachment"
      ? resource.attachmentId
      : resource._tag === "tool-output-image"
        ? `${resource.itemId}-${resource.index}-1200x900`
        : (resource.path ?? resource._tag).split("/").pop();
  const [, width, height] = /-(\d+)x(\d+)/.exec(name) ?? [];
  return {
    relativeUrl: `/api/assets/made-up/${encodeURIComponent(name)}`,
    expiresAt: Date.now() + 36e5,
    ...(width && { imageDimensions: { width: Number(width), height: Number(height) } }),
  };
}
