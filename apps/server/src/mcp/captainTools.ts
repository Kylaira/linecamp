import type { LCMcpToolId } from "@linecamp/shared/lcMcpToolPresentation";

/**
 * All a captain can call: what it takes to talk to the user and to run threads. Whatever is
 * missing here is for its threads to do.
 */
export const CAPTAIN_TOOLS: ReadonlySet<string> = new Set<LCMcpToolId>([
  "message_user",
  "user_status_update",
  "request_secret",
  "delegate_task",
  "task_status",
  "task_cancel",
  "orchestrator_capabilities",
  "lc_thread_list",
  "lc_thread_read",
  "lc_thread_send",
  "lc_thread_interrupt",
  "lc_captain_thread",
  "lc_pending_request",
  // Its threads may not watch: LineCamp has the parent do it, and the captain passes the news on.
  "watch_pull_request",
  "unwatch_pull_request",
  "lc_project_list",
  "lc_environment_links",
  "lc_environment_link",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  // Answers a request for structured output, which only the thread that got it can.
  "lc_submit_output",
]);

export const CAPTAIN_TOOL_REFUSAL =
  "Captains cannot use this tool; delegate the work with `delegate_task` or `lc_thread_send` instead.";
