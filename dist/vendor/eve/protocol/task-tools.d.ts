import type { FactOf } from "./session-events/facts.js";
export declare const TASK_ID_INPUT = "taskId";
export declare const TASK_WAIT_TOOL_NAME = "eve__task_wait";
export declare const TASK_CANCEL_TOOL_NAME = "eve__task_cancel";
export declare const TASK_TOOL_NAMES: readonly string[];
export declare function isTaskControlTool(toolName: string): boolean;
export declare const TOO_MANY_TASKS_CODE = "TOO_MANY_TASKS";
export declare const UNKNOWN_TASK_CODE = "UNKNOWN_TASK";
export declare function isTaskAdmissionRefused(call: {
    readonly outcome?: string;
    readonly cause?: FactOf<"call.settled">["data"]["cause"];
}): boolean;
