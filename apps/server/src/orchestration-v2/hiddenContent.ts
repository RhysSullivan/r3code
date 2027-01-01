import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isHiddenToolCall, withoutHiddenToolCall } from "@t3tools/shared/hiddenToolCall";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { OPENCODE_CODE_MODE_TOOL_NAME } from "@t3tools/shared/toolOutput";
import * as Predicate from "effect/Predicate";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

const HIDDEN = "[Hidden]";

/** Items of another thread that only the card in that thread may show. */
const HIDDEN_ITEM_TYPES: ReadonlySet<unknown> = new Set(["approval_request", "secret_request"]);

const T3_NOTE_OPENING = /^\[(?:T3 Code|R3Code): /u;

// A note opens a line and closes a paragraph; a page of a longer text can cut its end off.
const T3_NOTE = /(^|\n)\[(?:T3 Code|R3Code): [\s\S]*?(?:\](?=[^\S\n]*(?:\n\s*\n|\s*$))|$)/gu;

const withoutT3Notes = (text: string): string => text.replace(T3_NOTE, `$1${HIDDEN}`);

const readsAsJson = (text: string) => /^\s*[[{]/u.test(text);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The call `t3_thread_read` quotes as JSON, which a page can cut anywhere. */
function quotedCall(text: string): string {
  const call = parseJson(text);
  if (Predicate.isObject(call) && typeof call.toolName === "string") {
    if (isHiddenToolCall(call.toolName)) return HIDDEN;
    if (!readsThreads(call.toolName)) return text;
    const output = redact(call.output);
    return output === call.output ? text : JSON.stringify({ ...call, output });
  }
  const toolName = /^\{\s*"toolName":\s*"([^"]+)"/u.exec(text)?.[1];
  return toolName === undefined || readsThreads(toolName) ? HIDDEN : text;
}

function redactReadItem(item: Readonly<Record<string, unknown>>, text: string) {
  const { type } = item;
  if (HIDDEN_ITEM_TYPES.has(type)) {
    return { ...item, text: HIDDEN, ...("title" in item ? { title: null } : {}) };
  }
  const isT3Prompt =
    type === "user_message" && item.creationSource === "server" && T3_NOTE_OPENING.test(text);
  const shown = isT3Prompt
    ? HIDDEN
    : type === "dynamic_tool"
      ? quotedCall(text)
      : withoutT3Notes(text);
  return shown === text ? item : { ...item, text: shown };
}

/** Returns the same value when there was nothing to hide. */
function redact(value: unknown): unknown {
  if (typeof value === "string") {
    const parsed = readsAsJson(value) ? parseJson(value) : undefined;
    if (parsed === undefined) return withoutT3Notes(value);
    const redacted = redact(parsed);
    return redacted === parsed ? value : JSON.stringify(redacted);
  }
  if (Array.isArray(value)) {
    const redacted = value.map(redact);
    return redacted.every((entry, index) => entry === value[index]) ? value : redacted;
  }
  if (!Predicate.isObject(value)) return value;
  if (typeof value.itemId === "string" && typeof value.text === "string") {
    return redactReadItem(value, value.text);
  }
  let changed = false;
  const redacted = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      const next = key === "pendingApproval" ? null : redact(entry);
      changed ||= next !== entry;
      return [key, next];
    }),
  );
  return changed ? redacted : value;
}

/** T3's own tools quote threads, and so can code that calls them. */
const readsThreads = (toolName: string | null): boolean =>
  resolveT3McpToolId(toolName) !== null || toolName === OPENCODE_CODE_MODE_TOOL_NAME;

/** What a client may read of a tool result: no secret, approval or instruction of another thread. */
export function withoutHiddenToolOutput(item: ToolItem): ToolItem {
  const call = withoutHiddenToolCall(item);
  if (call !== item || !readsThreads(item.toolName)) return call;
  const output = redact(item.output);
  return output === item.output ? item : { ...item, output };
}

const isT3Prompt = (
  message: Pick<OrchestrationV2ConversationMessage, "createdBy" | "creationSource" | "text">,
): boolean =>
  message.createdBy === "agent" &&
  message.creationSource === "server" &&
  T3_NOTE_OPENING.test(message.text);

/** T3's own prompts reach its agents as messages. Clients show the notification each comes with. */
export const withoutT3Prompt = (
  message: OrchestrationV2ConversationMessage,
): OrchestrationV2ConversationMessage => (isT3Prompt(message) ? { ...message, text: "" } : message);

/** The step such a prompt leaves when nothing else stands for it. */
export const withoutT3PromptText = (
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>,
): OrchestrationV2TurnItem => (isT3Prompt(item) ? { ...item, text: HIDDEN } : item);

/** A whole item for a client, without what no client may read. */
export const withoutHiddenContent = (item: OrchestrationV2TurnItem): OrchestrationV2TurnItem =>
  item.type === "user_message"
    ? withoutT3PromptText(item)
    : item.type === "dynamic_tool"
      ? withoutHiddenToolOutput(item)
      : item;
