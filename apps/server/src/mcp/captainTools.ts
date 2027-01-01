import type { T3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

/**
 * All a captain can call: what it takes to talk to the user, to run threads and to keep its
 * Claude Project, whose text steers those threads. Whatever is missing here is for its threads to do.
 */
export const CAPTAIN_TOOLS: ReadonlySet<string> = new Set<T3McpToolId>([
  "message_user",
  "user_status_update",
  "show_thread_visual",
  "request_secret",
  "delegate_task",
  "task_status",
  "task_cancel",
  "orchestrator_capabilities",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_send",
  "t3_thread_interrupt",
  "t3_captain_thread",
  "t3_pending_request",
  // Its threads may not watch: T3 Code has the parent do it, and the captain passes the news on.
  "watch_pull_request",
  "unwatch_pull_request",
  "t3_project_list",
  "t3_claude_project_list",
  "t3_claude_project_get",
  "t3_claude_project_create",
  "t3_claude_project_update",
  "t3_claude_project_delete",
  "t3_claude_project_set_thread",
  "t3_claude_project_read_file",
  "t3_claude_project_write_file",
  "t3_claude_project_delete_file",
  "t3_claude_project_search",
  "t3_group_create",
  "t3_group_post",
  "t3_group_read",
  "t3_group_list",
  "t3_group_members",
  "t3_group_close",
  "t3_message_search",
  "t3_responsibilities_update",
  "t3_responsibilities_list",
  "t3_environment_links",
  "t3_environment_link",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  // Answers a request for structured output, which only the thread that got it can.
  "t3_submit_output",
]);

export const CAPTAIN_TOOL_REFUSAL =
  "Captains cannot use this tool; delegate the work with `delegate_task` or `t3_thread_send` instead.";
