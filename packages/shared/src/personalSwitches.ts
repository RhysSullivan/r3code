/**
 * What a server can switch off, set in its environment. Without these variables everything is on,
 * as upstream. Each is taken out of the environment once read: agents inherit it,
 * and a test run of T3 Code in an agent's shell has to see the defaults.
 */
const take = (name: string): string | undefined => {
  const { env } = process;
  const value = env[name]?.trim();
  delete env[name];
  return value;
};

const list = (value: string | undefined): ReadonlyArray<string> =>
  (value ?? "").split(",").flatMap((entry) => entry.trim() || []);

/** Whether T3 links, polls and watches agents' pull requests and tells agents to link them. */
export const pullRequestTracking = take("T3CODE_PULL_REQUEST_TRACKING")?.toLowerCase() !== "false";

/** Driver kinds this server does not load. */
export const unusedProviders: ReadonlySet<string> = new Set(list(take("T3CODE_UNUSED_PROVIDERS")));

/** Matches exact names, and whole families with a trailing `*`. */
const makeToolFilter =
  (patterns: ReadonlyArray<string>) =>
  (tool: string): boolean =>
    patterns.some((pattern) =>
      pattern.endsWith("*") ? tool.startsWith(pattern.slice(0, -1)) : tool === pattern,
    );

/** T3 tools that agents are not offered. A call by name still works. */
export const isHiddenAgentTool = makeToolFilter(list(take("T3CODE_HIDDEN_AGENT_TOOLS")));

const hours = Number(take("T3CODE_EVENT_HISTORY_HOURS"));
/**
 * How long the event log keeps what the chats already hold, in hours. Only a device that reconnects
 * reads it, and one that was away longer loads its chats anew instead. Undefined: upstream's day.
 */
export const eventHistoryHours = hours > 0 ? hours : undefined;
