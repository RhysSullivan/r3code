import { FLOWS as mobileFlows, SCREENS as mobile } from "../screens.mjs";

const READ_ALOUD = {
  environmentId: null,
  model: "",
  voice: "",
  speed: 1,
  language: "auto",
  skipCodeBlocks: true,
  backgroundPlayback: true,
};

export const SCREENS = {
  list: mobile.list,
  threads: mobile.threads,
  notifications: mobile.notifications,
  // The first of them, because turning the phone keeps the row at the top, not the ones below it.
  groups: { ...mobile.groups, see: ["Sensor names for everyone"] },
  chat: {
    open: "/threads/studio/thread-0",
    see: ["Climbing beans"],
    steps: ["type=Half a reply, still being"],
  },
  group: { open: "/threads/studio/group:0", see: ["degrees Celsius", "it now says"] },
  closedGroup: { open: "/threads/studio/group:3", see: ["Closed", "Reopen"] },
  goal: { open: "/threads/studio/thread-5", see: ["Climbing beans"] },
  stopped: { open: "/threads/studio/thread-6", see: ["Climbing beans"] },
  question: { open: "/threads/studio/thread-7", see: ["front panel"] },
  project: { open: "/threads/studio/captain-0", see: ["Climbing beans"] },
  /** One kind of content each, see page/chats.js. */
  photos: { open: "/threads/studio/thread-30", see: ["The balcony", "How does it look"] },
  files: { open: "/threads/studio/thread-31", see: ["your recording"] },
  tools: { open: "/threads/studio/thread-32", see: ["Its filter is old"] },
  parts: { open: "/threads/studio/thread-33", see: ["That is all"] },
  mentions: { open: "/threads/studio/thread-34", see: ["Bed 2 is in"] },
  background: { open: "/threads/studio/thread-35", see: ["runs in the background"] },
  code: { open: "/threads/studio/thread-29", see: ["The south wall is dry"] },
  workflow: {
    open: "/threads/studio/thread-36",
    see: ["The beds are planned", "South wall"],
  },
  captain: { open: "/threads/studio/captain-20", see: ["Three threads are on it"] },
  settings: { open: "/settings", see: ["Appearance"] },
  comment: {
    open: "/threads/studio/thread-0",
    see: ["Climbing beans"],
    steps: ["eval=openReviewComment()", "see=garden/beds.ts"],
  },
  aloud: {
    open: "/threads/studio/thread-0",
    prefs: { readAloud: { ...READ_ALOUD, provider: "system" } },
    needs: "SpeechSynthesizer",
    see: ["Climbing beans"],
    steps: ["tap=Read aloud", "see=Reading aloud"],
    without: ["see=Copy message", "lacks=Read aloud"],
  },
  voice: {
    open: "/settings/voice",
    prefs: { readAloud: { ...READ_ALOUD, provider: "system" } },
    needs: "SpeechSynthesizer",
    see: ["Raw audio"],
    steps: ["reveal=Speech provider", "see=Speech provider"],
    without: ["lacks=Speech provider"],
  },
  about: {
    open: "/settings/about",
    needs: "SpeechSynthesizer",
    see: ["Rate R3Code"],
    steps: ["lacks=Install build"],
    without: ["see=Install build"],
  },
  new: { open: "/new", see: ["What should we build"] },
};

const planter = "Which railing planter";
export const FLOWS = [
  // What the user does with the list and with notifications is the same in both apps.
  ...mobileFlows
    .filter(({ screen }) => screen === "notifications" || screen === "list")
    .map((flow) => ({
      ...flow,
      // The times are one level down in this app's menu.
      steps: flow.steps.flatMap((step) => (step === "tap=1 hour" ? ["tap=Snooze", step] : [step])),
    })),
  {
    screen: "notifications",
    pose: "folded",
    steps: [
      `hold=${planter}`,
      "tap=Snooze",
      "tap=1 hour",
      `gone=${planter}`,
      "tap=Snoozed and settled",
      `hold=${planter}`,
      "tap=Wake",
      "tap=Back to notifications",
      `see=${planter}`,
    ],
  },
  {
    screen: "group",
    pose: "folded",
    steps: ["type=@", "see=@weather-station"],
  },
  {
    screen: "list",
    pose: "folded",
    steps: ["scroll=500", "see=Recipe Box", "scroll=-500", "see=Garden Planner"],
  },
  {
    screen: "list",
    pose: "folded",
    steps: [
      "pick=Recipe Box",
      "expect=list closed",
      "chat=Recipe Box",
      "tap=Back",
      "expect=list open",
    ],
  },
  {
    screen: "list",
    pose: "upright",
    steps: [
      "pick=Recipe Box",
      "expect=list closed",
      "list=open",
      "hold=Garden Planner",
      "see=Move down",
    ],
  },
  {
    screen: "threads",
    pose: "sideways",
    steps: [
      "pick=Fix the drip timer",
      "expect=list open",
      "chat=Fix the drip timer",
      "list=closed",
      "expect=list closed",
      "list=open",
      "expect=list open",
    ],
  },
  // The finger pulls the sidebar in from anywhere on the messages. Let go early, it returns.
  {
    screen: "chat",
    pose: "upright",
    steps: [
      "finger=200,400 290,405",
      "lift=1",
      "gone=Kayak",
      "finger=200,400 420,410",
      "see=Garden Planner",
      "lift=1",
      "see=Kayak",
      "finger=640,400 400,410",
      "lift=1",
      "gone=Kayak",
      "flick=200,400 320,405",
      "see=Kayak",
      "flick=600,400 450,405",
      "gone=Kayak",
      "flick=200,400 320,405",
      "reveal=Recipe Box",
      "tap=Recipe Box",
      "chat=Recipe Box",
      "gone=Kayak",
    ],
  },
  // A scroll stays one, also of code to the side.
  {
    screen: "chat",
    pose: "upright",
    steps: [
      "finger=300,600 330,400",
      "lift=1",
      "gone=Kayak",
      "finger=600,540 450,545",
      "lift=1",
      "finger=450,540 640,545",
      "lift=1",
      "gone=Kayak",
    ],
  },
  // Where there is room it stays beside the chat, as the button has it.
  {
    screen: "chat",
    pose: "sideways",
    steps: [
      "list=closed",
      "finger=300,400 520,410",
      "see=Aquarium",
      "expect=list closed",
      "lift=1",
      "expect=list open",
      "finger=500,400 700,410",
      "lift=1",
      "expect=list open",
    ],
  },
  // The shortcut and the button know of the one that a finger pulled in.
  {
    screen: "chat",
    pose: "upright",
    steps: [
      "flick=200,400 320,405",
      "see=Kayak",
      'eval=pressShortcut("toggleSidebar")',
      "gone=Kayak",
      "expect=list closed",
      'eval=pressShortcut("toggleSidebar")',
      "see=Kayak",
      "expect=list open",
    ],
  },
  // Folded with it open, the phone shows the chat, and unfolded it starts closed.
  {
    screen: "chat",
    pose: "upright",
    steps: [
      "flick=200,400 320,405",
      "see=Kayak",
      "fold=folded",
      "see=still being",
      "gone=Kayak",
      "fold=upright",
      "see=still being",
      "gone=Kayak",
      "flick=200,400 320,405",
      "see=Kayak",
    ],
  },
  // On a chat that lies on top of another one, a finger goes back instead.
  {
    screen: "project",
    pose: "upright",
    steps: [
      "tap=Balcony",
      "chat=Balcony",
      "see=Back",
      "finger=200,400 420,410",
      "lift=1",
      "gone=Kayak",
    ],
  },
  // The list of a project stays beside what it leads to.
  ...["upright", "sideways"].map((pose) => ({
    screen: "project",
    pose,
    steps: [
      "tap=Responsibilities",
      "tap=Plan the beds until June",
      "chat=Sort tent photos",
      "see=Coming up",
    ],
  })),
  {
    screen: "project",
    pose: "upright",
    steps: ["tap=Responsibilities", "list=open", "gone=Coming up", "list=closed", "see=Coming up"],
  },
  // A chat that is picked starts with its conversation, also the one where the list was left open.
  ...["upright", "sideways"].map((pose) => ({
    screen: "project",
    pose,
    steps: [
      "tap=Responsibilities",
      "see=Coming up",
      "list=open",
      "pick=Recipe Box",
      "chat=Recipe Box",
      "list=closed",
      "gone=Nothing in progress",
      "list=open",
      "pick=Garden Planner",
      "chat=Garden Planner",
      "list=closed",
      "gone=Coming up",
    ],
  })),
  ...["captain-3", "captain-0", "thread-2"].map((chat) => ({
    screen: "project",
    pose: "sideways",
    steps: [
      "tap=Responsibilities",
      "see=Coming up",
      `eval=openLink("t3code://threads/studio/${chat}")`,
      "gone=Coming up",
      "gone=Nothing in progress",
    ],
  })),
  {
    screen: "project",
    pose: "upright",
    steps: ["tap=Responsibilities", "see=Coming up", "tap=Balcony", "gone=Coming up"],
  },
  // Folded, the list is back after what it led to, but not in a chat that a link opens.
  {
    screen: "project",
    pose: "folded",
    steps: [
      "tap=Responsibilities",
      "tap=Plan the beds until June",
      "chat=Sort tent photos",
      'eval=openLink("t3code://threads/studio/captain-0")',
      "chat=Garden Planner",
      "gone=Coming up",
    ],
  },
  {
    screen: "project",
    pose: "folded",
    steps: [
      "tap=Responsibilities",
      "see=Coming up",
      'eval=openLink("t3code://threads/studio/captain-0")',
      "gone=Coming up",
    ],
  },
  {
    screen: "chat",
    pose: "folded",
    steps: [
      "fold=upright",
      "see=still being",
      "fold=sideways",
      "see=still being",
      "fold=folded",
      "see=still being",
    ],
  },
  {
    screen: "project",
    pose: "folded",
    steps: [
      "tap=Project",
      "see=No drilling into the railing",
      "tap=Files",
      "see=planters.csv",
      "tap=Back",
      "see=Fix the drip timer",
    ],
  },
  {
    screen: "project",
    pose: "folded",
    steps: [
      "tap=Responsibilities",
      "tap=Plan the beds until June",
      "chat=Sort tent photos",
      "tap=Back",
      "see=Order the seeds for spring",
    ],
  },
  {
    screen: "threads",
    pose: "folded",
    steps: [
      "hold=Fix the drip timer",
      "tap=Move to Project",
      "reveal=Remove from Garden Planner",
      "see=Remove from Garden Planner",
    ],
  },
  { screen: "project", pose: "folded", steps: ["tap=Balcony", "chat=Balcony"] },
  {
    screen: "project",
    pose: "sideways",
    steps: ["tap=Responsibilities", "see=Water twice a week", "chat=Garden Planner"],
  },
  {
    screen: "new",
    pose: "folded",
    steps: [
      "tap=Opus 5.6",
      "see=Claude Opus 5.6",
      "tap=Close",
      "gone=Claude Opus 5.6",
      "type=First message",
      "see=First message",
    ],
  },
  {
    screen: "settings",
    pose: "folded",
    steps: ["tap=Appearance", "see=Theme", "tap=Back", "see=Environments"],
  },
];
