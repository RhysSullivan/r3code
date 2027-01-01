/**
 * The screens by name. `prefs` are settings saved on the phone, `open` is an app link, `see` is text
 * that shows it is there, and `steps` are done first, as on the command line. Unfolded, a list is
 * beside or over a chat, so `unfolded` opens one and shows the list.
 * `refolded` is what must show after folding once more; without it, any page that is not empty will do.
 */
const PROJECT = "/threads/studio/captain-0";
const page = (navigationTab, ...see) => ({ prefs: { navigationTab }, see });
/** `way` leads to its part of the list that is beside or over the chat. */
const listPage = (tab, way, ...see) => ({
  ...page(tab, ...see),
  unfolded: { open: PROJECT, way, see: ["Climbing beans"] },
});

export const SCREENS = {
  list: listPage("projects", "scroll=-9999", "Garden Planner", "Recipe Box"),
  notifications: listPage(
    "notifications",
    "pick=Notifications",
    // Nothing else says this one.
    "The tent needs a new pole",
    "Which railing planter do you like?",
  ),
  threads: listPage("threads", "pick=Threads", "Fix the drip timer"),
  groups: listPage("groupChats", "pick=Group chats", "Who tests the enclosure"),
  group: {
    ...page("groupChats", "degrees Celsius", "it now says"),
    open: "/threads/studio/group:0",
  },
  closedGroup: { ...page("groupChats", "Closed", "Reopen"), open: "/threads/studio/group:3" },
  /** A long answer with a list, a table and code, and a reply half written. */
  chat: {
    ...page("threads", "Climbing beans"),
    open: "/threads/studio/thread-0",
    steps: ["type=Half a reply, still being"],
  },
  goal: { ...page("threads", "Climbing beans"), open: "/threads/studio/thread-5" },
  stopped: { ...page("threads", "Climbing beans"), open: "/threads/studio/thread-6" },
  question: { ...page("threads", "front panel"), open: "/threads/studio/thread-7" },
  project: { ...page("projects", "Climbing beans"), open: PROJECT },
  /** One kind of content each, see page/chats.js. */
  photos: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-30",
    see: ["The balcony", "How does it look"],
  },
  files: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-31",
    see: ["your recording"],
  },
  tools: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-32",
    see: ["Its filter is old"],
  },
  parts: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-33",
    see: ["That is all"],
  },
  mentions: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-34",
    see: ["Bed 2 is in"],
  },
  background: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-35",
    see: ["runs in the background"],
  },
  code: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-29",
    see: ["The south wall is dry"],
  },
  workflow: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/thread-36",
    see: ["The beds are planned", "South wall"],
  },
  captain: {
    prefs: { navigationTab: "threads" },
    open: "/threads/studio/captain-20",
    see: ["Three threads are on it"],
  },
  settings: {
    open: "/settings",
    see: ["Appearance"],
    unfolded: { see: ["Environments"] },
    refolded: ["On this device", "studio", "phone.invalid"],
  },
};

/** Widths and heights of an iPhone Duo in points, as iOS 27.1 reports them (lib/device-type.test.ts). */
export const POSES = {
  folded: { width: 466, height: 678 },
  upright: { width: 669, height: 951 },
  sideways: { width: 951, height: 669 },
};

/** One of these, or any other such as 389x951. */
export const sizeOf = (pose) => {
  const [, width, height] = /^(\d+)x(\d+)$/.exec(pose) ?? [];
  const size = POSES[pose] ?? (width && { width: Number(width), height: Number(height) });
  if (!size)
    throw new Error(
      `There is no size "${pose}". Take ${Object.keys(POSES).join(", ")}, or one such as 389x951.`,
    );
  return size;
};

const half = "see=still being";
const planter = "Which railing planter";
const putAway = (action) => [`hold=${planter}`, `tap=${action}`];
/** What people do, played on the page. `check` runs these after it has opened every screen. */
export const FLOWS = [
  // Upright, the list makes room once a chat is picked.
  { screen: "list", pose: "upright", steps: ["pick=Recipe Box", "expect=list closed"] },
  // Garden Planner is open already, so no other page opens there.
  { screen: "list", pose: "upright", steps: ["pick=Garden Planner", "expect=list closed"] },
  { screen: "list", pose: "sideways", steps: ["pick=Recipe Box", "expect=list open"] },
  {
    screen: "list",
    pose: "folded",
    steps: ["pick=Recipe Box", "expect=list closed", "tap=Back", "expect=list open"],
  },
  // Upright, the list stays open while notifications are resolved from it.
  ...["Settle", "1 hour"].map((action) => ({
    screen: "notifications",
    pose: "upright",
    steps: [
      `pick=${planter}`,
      "expect=list closed",
      "list=open",
      ...putAway(action),
      `gone=${planter}`,
      "expect=list open",
      "tap=Undo",
      `see=${planter}`,
      "expect=list open",
    ],
  })),
  {
    screen: "notifications",
    pose: "sideways",
    steps: [`pick=${planter}`, ...putAway("Settle"), "expect=list open", "chat=Route along"],
  },
  {
    screen: "notifications",
    pose: "folded",
    steps: [`pick=${planter}`, "tap=Back", ...putAway("Settle"), `gone=${planter}`, "see=Herbs"],
  },
  // Turned in between, with an answer half written.
  {
    screen: "notifications",
    pose: "sideways",
    steps: [
      `pick=${planter}`,
      "type=The narrow one, still being",
      "fold=upright",
      half,
      "list=open",
      ...putAway("Settle"),
      "expect=list open",
      "fold=sideways",
      "chat=Balcony",
      half,
    ],
  },
  // Gone on to the next one sideways. Taking it back upright leaves the list where it is.
  {
    screen: "notifications",
    pose: "sideways",
    steps: [
      `pick=${planter}`,
      ...putAway("Settle"),
      "chat=Route along",
      "fold=upright",
      "list=open",
      "tap=Undo",
      `see=${planter}`,
      "expect=list open",
    ],
  },
  {
    screen: "chat",
    pose: "folded",
    steps: ["fold=upright", half, "fold=sideways", half, "fold=folded", half],
  },
];
