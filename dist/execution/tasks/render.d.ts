import type { JSONValue } from "ai";
import type { ToolModelResult } from "../../types.js";
import type { AgentTask } from "./table.js";
export declare function taskReceipt(task: AgentTask, started: boolean): string;
export declare const TASK_WAIT_DESCRIPTION = "Wait silently until a running task produces a <task_result>, a new message arrives, or timeoutSeconds pass (never stops a task). Call sparingly\u2014only when withholding a reply while waiting; otherwise reply now and results still arrive automatically.";
export declare const TASK_WAIT_TIMEOUT_DESCRIPTION = "Optional max wait in seconds (default 1800, no upper limit). Omit unless waiting >30m; don't poll with short timeouts.";
export declare const TASK_CANCEL_DESCRIPTION = "Stop a task's current work (any already-finished result still arrives). Ends agent/one-shot tasks; resumable tasks stay callable by taskId.";
export declare const TASK_CANCEL_TASK_ID_DESCRIPTION = "Task id to stop, from its \"Started task\" receipt or [Tasks] note.";
export declare const TASK_SYSTEM_BLOCK: string;
export declare const FINAL_REPLY_TASK_SYSTEM_BLOCK: string;
export declare const TASK_APPROVAL_GUIDANCE = "- status=\"waiting_on_person\" means the task is paused on a request the person answers in their own card (waitingOn names its kind). Don't redo or re-ask it; if the person asks about that work, tell them it is waiting on their answer.";
export declare const AGENT_SERVE_TOOL_DESCRIPTION = "Runs asynchronously as a task with no prior conversation context. Batch independent calls before waiting; pass taskId only to follow up with an existing agent, or omit to start a new one.";
export declare const TASK_ID_INPUT_DESCRIPTION = "Existing task id (from its \"Started task\" receipt or [Tasks] note) to continue; omit to start a new task.";
export type TaskWaitResult = {
    status: "settled";
    settled: {
        id: string;
        status: "completed" | "failed";
    }[];
    working: string[];
} | {
    status: "timeout" | "interrupt";
    working: string[];
};
export declare const renderStoppedTask: (id: string) => string;
export declare function renderUnknownCancelTaskError(taskId: string): string;
export declare function renderTooManyTasksError(max: number, workingIds: readonly string[]): string;
export declare function renderTaskWaitResult(result: TaskWaitResult, waitedMs: number): string;
export interface ListedTask {
    readonly id: string;
    readonly tool: string;
    readonly label?: string;
}
export declare function renderTasksNote(input: {
    readonly idle: readonly ListedTask[];
    readonly working: readonly ListedTask[];
    readonly awaitingApproval?: ReadonlySet<string>;
}): string;
export declare const TASK_RESULTS_MAX_BYTES: number;
export declare const TASK_RESULTS_MAX_LINES = 2000;
export declare function taskResultSize(text: string): {
    bytes: number;
    lines: number;
};
export declare function truncateTaskResult(text: string): string;
export declare function renderModelOutput(output: ToolModelResult): JSONValue;
export declare function renderTaskResult(id: string, tool: string, status: string, output: unknown): {
    bytes: number;
    lines: number;
    content: string;
};
