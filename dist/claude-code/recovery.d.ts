import type { ClaudeTranscriptLine } from "../types.js";
import { type ToolUse } from "./transcript.js";
export declare function finishedTurn(lines: readonly ClaudeTranscriptLine[], promptId: string): {
    text: string;
    silent: boolean;
} | undefined;
export declare function openCalls(lines: readonly ClaudeTranscriptLine[], promptId: string): ToolUse[];
export interface RecoveryCall extends ToolUse {
    status: "completed" | "failed" | "not-started";
    text?: string;
}
export declare function recoveryNote(calls: readonly RecoveryCall[], clipChars?: number): string;
