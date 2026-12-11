import type { JSONValue } from "ai";
import type { ToolAnswer, ToolQuestion } from "./define.js";
export declare const WORKFLOW_TOOL_MAX_ENTRIES = 64;
export declare const WORKFLOW_TOOL_MAX_BYTES: number;
export declare const WORKFLOW_TOOL_MAX_HISTORY_BYTES: number;
export type WorkflowToolJournalEntry = {
    kind: "step";
    name: string;
    output: JSONValue;
} | {
    kind: "ask";
    answer: ToolAnswer;
} | {
    kind: "sleep";
    result: {
        waitedSeconds?: number;
        interrupted?: boolean;
    };
};
export type WorkflowToolSuspendRequest = {
    kind: "ask";
    question: ToolQuestion;
} | {
    kind: "sleep";
    ms: number;
};
export interface WorkflowToolState {
    entries: WorkflowToolJournalEntry[];
}
export interface WorkflowToolSuspendResult {
    suspend: WorkflowToolSuspendRequest;
    entries: WorkflowToolJournalEntry[];
}
export declare function validateToolQuestion(value: ToolQuestion): ToolQuestion;
export declare function normalizeJournalJson(value: unknown, label: string): JSONValue;
export declare function workflowToolJournalBytes(entries: readonly WorkflowToolJournalEntry[]): number;
export declare function assertWorkflowToolBudget(entries: readonly WorkflowToolJournalEntry[], cumulativeBytes?: number): number;
