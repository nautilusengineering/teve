import type { JSONValue } from "ai";
import { fitStringPrefix, utf8Length } from "../../shared.js";
import type { ToolModelResult } from "../../types.js";
import type { AgentTask } from "./table.js";
import { TASK_CANCEL as TASK_CANCEL_TOOL_NAME, TASK_WAIT as TASK_WAIT_TOOL_NAME } from "./types.js";

export function taskReceipt(task: AgentTask, started: boolean): string {
  const { taskId } = task.binding;
  return started
    ? `Started task ${taskId}. Its result will arrive in a <task_result> message. To send it another message, call ${task.target.name} again with taskId ${taskId}.`
    : `Sent to task ${taskId}. Its reply will arrive in a <task_result> message.`;
}

// Adapted from execution/tasks/render.ts and shared/format-duration.ts in vercel/eve@372281a.
// Copyright 2026 Vercel, Inc. Apache-2.0. See src/vendor/eve/LICENSE.
export const TASK_WAIT_DESCRIPTION = `Wait silently until a running task produces a <task_result>, a new message arrives, or timeoutSeconds pass (never stops a task). Call sparingly—only when withholding a reply while waiting; otherwise reply now and results still arrive automatically.`;

export const TASK_WAIT_TIMEOUT_DESCRIPTION =
  "Optional max wait in seconds (default 1800, no upper limit). Omit unless waiting >30m; don't poll with short timeouts.";

export const TASK_CANCEL_DESCRIPTION =
  "Stop a task's current work (any already-finished result still arrives). Ends agent/one-shot tasks; resumable tasks stay callable by taskId.";

const TASK_ID_SOURCE = 'from its "Started task" receipt or [Tasks] note';

export const TASK_CANCEL_TASK_ID_DESCRIPTION = `Task id to stop, ${TASK_ID_SOURCE}.`;

const TASK_SYSTEM_BLOCK_OPENING = [
  "Tasks",
  '- A call that returns "Started task <id>" is a task: it keeps working while you continue. Every agent call is a task.',
  "- Each result arrives once, in a <task_result> message. Until then you know nothing about it, so don't guess or report its result.",
  "- Ending your reply doesn't end your turn. While tasks work, eve holds your turn and calls you again with each result.",
];

const TASK_SYSTEM_BLOCK_CLOSING = [
  "- Don't redo work you delegated. Never use sleep or shell commands to wait for a task.",
  `- To correct or continue an agent, or any task that accepts more input, call its tool again with its taskId. A new message never stops your tasks: answer it if it asks you something, decide whether it changes the work, then keep each task, correct an agent by taskId, or stop a task with ${TASK_CANCEL_TOOL_NAME}.`,
];

export const TASK_SYSTEM_BLOCK = [
  ...TASK_SYSTEM_BLOCK_OPENING,
  `- If you have nothing to tell the person until a result arrives, call ${TASK_WAIT_TOOL_NAME}. Start every independent task first, then wait.`,
  "- If the person should hear from you now, for example to confirm work is underway when they don't need the result yet, reply. When results arrive, report them without repeating yourself.",
  ...TASK_SYSTEM_BLOCK_CLOSING,
].join("\n");

export const FINAL_REPLY_TASK_SYSTEM_BLOCK = [
  ...TASK_SYSTEM_BLOCK_OPENING,
  `- Only your final reply reaches your caller. While tasks work, call ${TASK_WAIT_TOOL_NAME} instead of replying. Start every independent task first, then wait.`,
  ...TASK_SYSTEM_BLOCK_CLOSING,
].join("\n");

export const TASK_APPROVAL_GUIDANCE = `- status="waiting_on_person" means the task is paused on a request the person answers in their own card (waitingOn names its kind). Don't redo or re-ask it; if the person asks about that work, tell them it is waiting on their answer.`;

export const AGENT_SERVE_TOOL_DESCRIPTION =
  "Runs asynchronously as a task with no prior conversation context. Batch independent calls before waiting; pass taskId only to follow up with an existing agent, or omit to start a new one.";

export const TASK_ID_INPUT_DESCRIPTION = `Existing task id (${TASK_ID_SOURCE}) to continue; omit to start a new task.`;

export type TaskWaitResult =
  | { status: "settled"; settled: { id: string; status: "completed" | "failed" }[]; working: string[] }
  | { status: "timeout" | "interrupt"; working: string[] };

export const renderStoppedTask = (id: string) => `Stopped ${id}; it won't report back.`;

export function renderUnknownCancelTaskError(taskId: string): string {
  return `No task "${taskId}" is in this session. Copy an id from a "Started task" receipt or the [Tasks] note.`;
}

export function renderTooManyTasksError(max: number, workingIds: readonly string[]): string {
  return `${String(max)} tasks are already working (${workingIds.join(", ")}). Wait with ${TASK_WAIT_TOOL_NAME} or stop one with ${TASK_CANCEL_TOOL_NAME}, then try again.`;
}

export function renderTaskWaitResult(result: TaskWaitResult, waitedMs: number): string {
  switch (result.status) {
    case "settled":
      return renderSettledWait(result.settled, result.working);
    case "timeout":
      return `Stopped waiting after ${formatDuration(waitedMs)}; ${countWorking(result.working)}. ${resultsArriveLater(result.working.length)}`;
    case "interrupt":
      return `A new message arrived, so the wait ended after ${formatDuration(waitedMs)}; ${countWorking(result.working)}. Read the message, answer it if it asks you something, and decide whether it changes this work: ${interruptChoices(result.working.length)}`;
  }
}

function renderSettledWait(
  settled: Extract<TaskWaitResult, { readonly status: "settled" }>["settled"],
  working: readonly string[],
): string {
  if (settled.length === 0 && working.length === 0) return "No tasks are working.";
  const sentences: string[] = [];
  if (settled.length > 0) {
    const outcomes = settled.map((task) => `${task.id} ${task.status}`);
    const follows = settled.length === 1 ? "its result follows" : "their results follow";
    sentences.push(`${joinList(outcomes)}; ${follows}.`);
  }
  if (working.length > 0) {
    sentences.push(`${capitalize(countWorking(working))}: ${working.join(", ")}.`);
    const pending = working.length === 1 ? "its result" : "their results";
    sentences.push(
      `If your reply needs ${pending}, call ${TASK_WAIT_TOOL_NAME} again before replying.`,
    );
  }
  return sentences.join(" ");
}

function countWorking(working: readonly string[]): string {
  return working.length === 1
    ? "1 task is still working"
    : `${String(working.length)} tasks are still working`;
}

function resultsArriveLater(workingCount: number): string {
  return workingCount === 1
    ? "Its result arrives before your turn ends; wait again only if you need it now."
    : "Their results arrive before your turn ends; wait again only if you need them now.";
}

function interruptChoices(workingCount: number): string {
  const keep = workingCount === 1 ? "keep the task" : "keep the tasks";
  return `${keep}, call an agent again with its taskId to correct it, or stop a task with ${TASK_CANCEL_TOOL_NAME}.`;
}

function formatDuration(ms: number): string {
  if (ms < 1_000) return `${String(Math.max(0, Math.round(ms)))}ms`;
  const totalSeconds = Math.round(ms / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${String(hours)}h`);
  if (minutes > 0) parts.push(`${String(minutes)}m`);
  if (seconds > 0) parts.push(`${String(seconds)}s`);
  return parts.join(" ");
}

export interface ListedTask {
  readonly id: string;
  readonly tool: string;
  readonly label?: string;
}

export function renderTasksNote(input: {
  readonly idle: readonly ListedTask[];
  readonly working: readonly ListedTask[];
  readonly awaitingApproval?: ReadonlySet<string>;
}): string {
  const lines = ["[Tasks]", "<tasks>"];
  for (const task of input.working) {
    const status = input.awaitingApproval?.has(task.id) ? 'status="waiting_on_person" waitingOn="approval"' : 'status="working"';
    lines.push(`<task ${listedTaskAttributes(task)} ${status}/>`);
  }
  lines.push("</tasks>");
  if (input.idle.length > 0) {
    lines.push("<idle>");
    for (const task of input.idle) lines.push(`<task ${listedTaskAttributes(task)}/>`);
    lines.push("</idle>");
  }
  return lines.join("\n");
}

function listedTaskAttributes(task: ListedTask): string {
  return `id="${escapeAttribute(task.id)}" tool="${escapeAttribute(task.tool)}"`;
}

function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export const TASK_RESULTS_MAX_BYTES = 50 * 1024;
export const TASK_RESULTS_MAX_LINES = 2_000;

export function taskResultSize(text: string) {
  return { bytes: utf8Length(text) + 1, lines: text.split("\n").length };
}

export function truncateTaskResult(text: string): string {
  const fits = (value: string) => {
    const { bytes, lines } = taskResultSize(value.replaceAll("</task_result", "<\\/task_result"));
    return bytes <= TASK_RESULTS_MAX_BYTES && lines <= TASK_RESULTS_MAX_LINES;
  };
  if (fits(text)) return text;
  const preview = (cutoff: number) =>
    text.slice(0, cutoff) + `\n[truncated: ${text.length - cutoff} UTF-16 code units omitted. Use read_task to read the rest.]`;
  return preview(fitStringPrefix(text, TASK_RESULTS_MAX_BYTES, (cutoff) => fits(preview(cutoff))));
}

export function renderModelOutput(output: ToolModelResult): JSONValue {
  return output.type !== "content" ? output.value : output.value.map((part) =>
    part.type === "text" ? part.text : `[file: ${part.filename ?? part.mediaType}]`).join("\n");
}

export function renderTaskResult(id: string, tool: string, status: string, output: unknown) {
  const body = truncateTaskResult(typeof output === "string" ? output : JSON.stringify(output ?? null))
    .replaceAll("</task_result", "<\\/task_result");
  return { ...taskResultSize(body), content: `<task_result ${listedTaskAttributes({ id, tool })} status="${status}">${body}</task_result>` };
}
